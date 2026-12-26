import {
  Button,
  Checkbox,
  ContentCard,
  CopyField,
  FilterBar,
  FloatingDock,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  Icon,
  PropertyList,
  QuotaMeter,
  SecretField,
  SegmentedControl,
  SettingsRow,
  Stepper,
  Switch,
  TopBar,
  toastManager,
  type ActiveFilter,
  type ContentCardTone,
  type FilterField,
} from "@silan/ui/components";
import { useMemo, useState } from "react";
import { findNavItem, type ComposedDemoRouteId } from "../nav-catalog.ts";

interface Props {
  route: Extract<ComposedDemoRouteId, "demo-all-docs" | "demo-settings-security">;
}

interface DemoDocCard {
  readonly id: string;
  readonly title: string;
  readonly meta: string;
  readonly spaceKey: string;
  readonly spaceLabel: string;
  readonly kindKey: string;
  readonly kindLabel: string;
  readonly tone: ContentCardTone;
  readonly footerLeft: string;
  readonly footerRight: string;
  readonly lines: readonly string[];
  readonly checklist?: readonly { text: string; done: boolean }[];
}

const ALL_DOCS_ITEMS: readonly DemoDocCard[] = [
  {
    id: "doc-today",
    title: "2026 周六 12 月 26 日",
    meta: "今日随笔 · 刚刚更新",
    spaceKey: "daily",
    spaceLabel: "日常计划",
    kindKey: "note",
    kindLabel: "随笔",
    tone: "none",
    footerLeft: "日常计划",
    footerRight: "3 条待办",
    lines: [
      "清晨整理了京都 5 日行程与交通预算，把岚山渡月桥改到了 07:15 错峰出发。",
      "下午留出两小时读完《建筑的七盏明灯》第四章，并归档阅读卡片。",
    ],
  },
  {
    id: "doc-kyoto",
    title: "京都秋季 5 日慢逛手册",
    meta: "旅行规划 · 2 小时前",
    spaceKey: "travel",
    spaceLabel: "京都旅行",
    kindKey: "note",
    kindLabel: "动态笔记",
    tone: "mist",
    footerLeft: "京都旅行",
    footerRight: "2 篇子页",
    lines: ["以清晨步行与寺社慢逛为主线，兼顾宇治半日抹茶与鸭川黄昏散步。"],
    checklist: [
      { text: "确认关西机场快线时刻", done: true },
      { text: "核对同行朋友饮食偏好", done: false },
    ],
  },
  {
    id: "doc-reading",
    title: "设计系统与产品阅读合集",
    meta: "阅读摘录 · 昨天",
    spaceKey: "reading",
    spaceLabel: "阅读摘录",
    kindKey: "collection",
    kindLabel: "结构化合集",
    tone: "warm",
    footerLeft: "阅读摘录",
    footerRight: "7 条记录",
    lines: [
      "按文章、书籍、课程三类归档本地精读资料，支持表格 / 画廊 / 看板三态浏览。",
      "本周重点：极简纸面层次与人机协同边界设计。",
    ],
  },
  {
    id: "doc-budget",
    title: "12 月家庭开支与年度预算",
    meta: "生活账本 · 3 天前",
    spaceKey: "finance",
    spaceLabel: "生活账本",
    kindKey: "collection",
    kindLabel: "预算表",
    tone: "sage",
    footerLeft: "生活账本",
    footerRight: "结余 +12%",
    lines: [
      "固定开支、日常采买与年底旅行预留全部对齐，本月无计划外大额支出。",
      "已启用离线快照留痕，所有数据仅保存在本机。",
    ],
  },
  {
    id: "doc-review",
    title: "2026 年度个人复盘草案",
    meta: "长期成长 · 本周",
    spaceKey: "reading",
    spaceLabel: "阅读摘录",
    kindKey: "note",
    kindLabel: "复盘文档",
    tone: "stone",
    footerLeft: "长期成长",
    footerRight: "1,840 字",
    lines: [
      "回顾今年完成的三件小事：坚持清晨步行、整理 24 本精读书单、搭建本机知识库。",
      "明年关键词：留白、节奏感与低噪音工具。",
    ],
  },
];

const DOC_FILTER_FIELDS: readonly FilterField[] = [
  {
    key: "space",
    label: "空间",
    options: [
      { value: "daily", label: "日常计划" },
      { value: "travel", label: "京都旅行" },
      { value: "reading", label: "阅读摘录" },
      { value: "finance", label: "生活账本" },
    ],
  },
  {
    key: "kind",
    label: "形态",
    options: [
      { value: "note", label: "动态笔记" },
      { value: "collection", label: "结构化合集" },
    ],
  },
];

type SettingsCategoryId =
  | "general"
  | "spaces"
  | "secrets"
  | "budget-snapshots"
  | "devices";

const SETTINGS_CATEGORIES: readonly {
  id: SettingsCategoryId;
  label: string;
  icon: "sliders" | "folder" | "lock" | "shield-check" | "monitor";
}[] = [
  { id: "general", label: "通用与外观", icon: "sliders" },
  { id: "spaces", label: "空间与持续托付", icon: "folder" },
  { id: "secrets", label: "密钥与连接器", icon: "lock" },
  { id: "budget-snapshots", label: "预算与本机快照", icon: "shield-check" },
  { id: "devices", label: "跨设备协同", icon: "monitor" },
];

export function DemoAllDocsAndSettingsView({ route }: Props) {
  const meta = findNavItem(route);

  // Demo 05 state
  const [docView, setDocView] = useState<"gallery" | "list">("gallery");
  const [docFilters, setDocFilters] = useState<ActiveFilter[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>(["doc-kyoto", "doc-reading"]);

  // Demo 06 state
  const [settingsCat, setSettingsCat] = useState<SettingsCategoryId>("budget-snapshots");
  const [nightlySnap, setNightlySnap] = useState(true);
  const [autoPauseBudget, setAutoPauseBudget] = useState(true);
  const [compactDensity, setCompactDensity] = useState(false);
  const [autoMandateExpire, setAutoMandateExpire] = useState(true);
  const [allowPeerRelay, setAllowPeerRelay] = useState(false);
  const [recoveryStep, setRecoveryStep] = useState(1);

  const visibleDocs = useMemo(() => {
    if (docFilters.length === 0) return ALL_DOCS_ITEMS;
    return ALL_DOCS_ITEMS.filter((doc) =>
      docFilters.every((f) =>
        f.key === "space" ? doc.spaceKey === f.value : doc.kindKey === f.value,
      ),
    );
  }, [docFilters]);

  const toggleDocSelect = (id: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  if (route === "demo-all-docs") {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-8 sm:px-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{meta.groupLabel} / 05</span>
            <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
              {meta.title}
            </h1>
            <p className="m-0 text-sm text-muted-foreground">{meta.summary}</p>
          </div>
          <span className="text-xs text-muted-foreground">
            点击卡片右上圆圈可多选并呼出底部批量操作栏
          </span>
        </header>

        <section
          data-demo-all-docs=""
          className="relative flex min-h-[620px] flex-col overflow-hidden rounded-xl border border-border bg-card-tray/90 shadow-xs"
        >
          <TopBar
            breadcrumbs={[
              { id: "space", label: "我的空间" },
              { id: "all", label: "全部文档" },
            ]}
            searchPlaceholder="搜索文档、合集或标签…"
            onSearchClick={() => toastManager.add({ title: "打开文档快速检索", type: "info" })}
            right={
              <div className="flex items-center gap-2">
                <SegmentedControl
                  size="sm"
                  aria-label="文档视图切换"
                  value={docView}
                  onValueChange={(v) => setDocView(v === "list" ? "list" : "gallery")}
                >
                  <SegmentedControl.Item value="gallery">画廊</SegmentedControl.Item>
                  <SegmentedControl.Item value="list">列表</SegmentedControl.Item>
                </SegmentedControl>
                <Button
                  size="sm"
                  variant="primary"
                  leading={<Icon name="plus" size="xs" />}
                  onClick={() => toastManager.add({ title: "新建无框纸面文档", type: "success" })}
                >
                  新建
                </Button>
              </div>
            }
          />

          <div className="flex flex-1 flex-col gap-5 p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-2.5">
                <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
                  全部文档
                </h2>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {visibleDocs.length} 篇本机文档
                </span>
              </div>
              <FilterBar
                fields={DOC_FILTER_FIELDS}
                value={docFilters}
                onValueChange={setDocFilters}
              />
            </div>

            {docView === "gallery" ? (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {visibleDocs.map((doc) => {
                  const selected = selectedDocIds.includes(doc.id);
                  return (
                    <div key={doc.id} className="group/card relative flex flex-col">
                      <ContentCard
                        tone={doc.tone}
                        title={doc.title}
                        meta={doc.meta}
                        badge={<span aria-hidden="true" className="block size-5 shrink-0" />}
                        fadePreview
                        preview={
                          <div className="flex flex-col gap-2 text-[11.5px] leading-[1.6] text-muted-foreground">
                            {doc.lines.map((line, i) => (
                              <p key={i} className="m-0">
                                {line}
                              </p>
                            ))}
                            {doc.checklist ? (
                              <div className="flex flex-col gap-1.5 pt-0.5">
                                {doc.checklist.map((item, i) => (
                                  <div key={i} className="flex items-center gap-1.5 text-[11px]">
                                    <span
                                      aria-hidden="true"
                                      className={`inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                                        item.done
                                          ? "border-primary bg-primary text-primary-foreground"
                                          : "border-border-strong bg-transparent"
                                      }`}
                                    >
                                      {item.done ? (
                                        <Icon name="check" size="xs" className="size-2.5 text-primary-foreground" />
                                      ) : null}
                                    </span>
                                    <span
                                      className={`truncate ${
                                        item.done ? "line-through opacity-65" : "text-foreground/85"
                                      }`}
                                    >
                                      {item.text}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        }
                        footer={
                          <>
                            <span className="truncate">{doc.footerLeft}</span>
                            <span className="shrink-0 font-mono tabular-nums">{doc.footerRight}</span>
                          </>
                        }
                        onClick={() => toggleDocSelect(doc.id)}
                        className={selected ? "h-full ring-2 ring-foreground/45" : "h-full"}
                      />

                      <button
                        type="button"
                        aria-label={selected ? `取消选中 ${doc.title}` : `选中 ${doc.title}`}
                        aria-pressed={selected}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleDocSelect(doc.id);
                        }}
                        className={`absolute right-3.5 top-3.5 z-10 inline-flex size-5 cursor-pointer items-center justify-center rounded-full border transition-all ${
                          selected
                            ? "border-primary bg-primary text-primary-foreground opacity-100"
                            : "border-border-strong bg-card/90 text-transparent opacity-0 group-hover/card:opacity-100"
                        }`}
                      >
                        <Icon name="check" size="xs" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="overflow-hidden rounded-[12px] border border-border/80 bg-card shadow-card">
                <div className="divide-y divide-border/60">
                  {visibleDocs.map((doc) => {
                    const selected = selectedDocIds.includes(doc.id);
                    return (
                      <div
                        key={doc.id}
                        onClick={() => toggleDocSelect(doc.id)}
                        className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-accent/45"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <Checkbox
                            checked={selected}
                            onCheckedChange={() => toggleDocSelect(doc.id)}
                            aria-label={`选择 ${doc.title}`}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-[13.5px] font-medium text-foreground">
                              {doc.title}
                            </div>
                            <div className="truncate text-xs text-muted-foreground">{doc.meta}</div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-4 text-xs text-muted-foreground">
                          <span>{doc.spaceLabel}</span>
                          <span className="font-mono tabular-nums">{doc.footerRight}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="mt-auto flex justify-center pt-4">
              <FloatingDock
                count={selectedDocIds.length}
                actions={[
                  {
                    id: "archive",
                    label: "归档",
                    icon: <Icon name="folder" size="xs" />,
                    onClick: () =>
                      toastManager.add({
                        title: `已归档 ${selectedDocIds.length} 篇文档`,
                        type: "success",
                      }),
                  },
                  {
                    id: "move",
                    label: "移动至空间",
                    icon: <Icon name="arrow-right" size="xs" />,
                    onClick: () => toastManager.add({ title: "选择目标空间", type: "info" }),
                  },
                  {
                    id: "undo",
                    label: "撤回",
                    icon: <Icon name="refresh-cw" size="xs" />,
                    onClick: () => toastManager.add({ title: "已恢复上次归档", type: "info" }),
                  },
                ]}
                onClear={() => setSelectedDocIds([])}
              />
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-8 sm:px-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{meta.groupLabel} / 06</span>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
            {meta.title}
          </h1>
          <p className="m-0 text-sm text-muted-foreground">{meta.summary}</p>
        </div>
        <span className="text-xs text-muted-foreground">
          融解旧版复杂治理后台为极简 2 栏桌面设置体验
        </span>
      </header>

      <section
        data-demo-settings=""
        className="grid overflow-hidden rounded-xl border border-border bg-background shadow-xs md:h-[680px] md:grid-cols-[224px_1fr]"
      >
        {/* Left Compact Settings Nav */}
        <aside
          data-demo-settings-aside=""
          className="flex min-h-0 flex-col gap-1 border-b border-border/75 bg-surface-subtle/65 p-3 md:border-r md:border-b-0"
        >
          <div className="px-2 pb-2 pt-1 text-[11px] font-medium text-muted-foreground">
            个人设置与安全隐私
          </div>
          {SETTINGS_CATEGORIES.map((cat) => {
            const active = settingsCat === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setSettingsCat(cat.id)}
                className={`flex h-8 w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 text-left text-[13px] transition-colors ${
                  active
                    ? "bg-fill-active font-medium text-foreground"
                    : "font-normal text-muted-foreground hover:bg-accent/65 hover:text-foreground"
                }`}
              >
                <Icon
                  name={cat.icon}
                  size="xs"
                  className={active ? "shrink-0 text-foreground" : "shrink-0 text-muted-foreground"}
                />
                <span className="truncate">{cat.label}</span>
              </button>
            );
          })}

          <div className="mt-auto hidden rounded-lg border border-border/70 bg-card/75 p-3 md:block">
            <div className="text-[11px] font-medium text-foreground">本机密钥保险库</div>
            <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              离线加密运行中 · 零明文云端同步
            </div>
          </div>
        </aside>

        {/* Right High-Density Settings Canvas */}
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto bg-card-tray/65 p-6">
          {settingsCat === "budget-snapshots" ? (
            <>
              <Frame>
                <FrameHeader>
                  <FrameTitle>本机存储与认知预算</FrameTitle>
                  <FrameDescription>
                    实时掌握本机加密数据体积与本月自主整理额度，超限时温和提醒而非静默失败。
                  </FrameDescription>
                </FrameHeader>
                <FramePanel className="flex flex-col gap-4">
                  <QuotaMeter
                    label="本机加密存储空间"
                    usedLabel="6.4 GB"
                    totalLabel="20 GB"
                    percent={32}
                    segments={[
                      { id: "docs", label: "文档与笔记", percent: 14, valueLabel: "2.8 GB", tone: "primary" },
                      { id: "media", label: "原件附件", percent: 12, valueLabel: "2.4 GB", tone: "secondary" },
                      { id: "snap", label: "加密快照", percent: 6, valueLabel: "1.2 GB", tone: "neutral" },
                    ]}
                  />
                  <div className="h-px bg-border/60" />
                  <QuotaMeter
                    label="本月自主整理预算"
                    usedLabel="78%"
                    totalLabel="100%"
                    percent={78}
                    hint="达到 90% 时自动暂停后台整理，仅响应你的主动指令。"
                  />
                </FramePanel>
                <FramePanel className="divide-y divide-border/70">
                  <SettingsRow
                    title="夜间自动增量快照"
                    description="每晚 23:30 自动加密备份当日变更，默认保留最近 14 天。"
                    control={
                      <Switch
                        checked={nightlySnap}
                        onCheckedChange={setNightlySnap}
                        aria-label="夜间自动增量快照"
                      />
                    }
                  />
                  <SettingsRow
                    title="临近预算上限自动降频"
                    description="超过 90% 时停止自动摘要任务，保留对话与检索响应。"
                    control={
                      <Switch
                        checked={autoPauseBudget}
                        onCheckedChange={setAutoPauseBudget}
                        aria-label="临近预算上限自动降频"
                      />
                    }
                  />
                  <SettingsRow
                    title="快照恢复主密钥"
                    description="离线解封加密快照时使用，默认掩码隐藏。"
                    control={
                      <div className="w-60">
                        <SecretField
                          defaultValue="sk-silan-snap-9f2a8c4e"
                          readOnly
                          onCopy={() => toastManager.add({ title: "已复制主密钥指纹", type: "success" })}
                        />
                      </div>
                    }
                  />
                </FramePanel>
              </Frame>

              <Frame>
                <FrameHeader>
                  <FrameTitle>安全恢复演练向导</FrameTitle>
                  <FrameDescription>
                    在独立沙盒中无损验证最新加密快照的完整性，不影响当前正在编辑的文档。
                  </FrameDescription>
                </FrameHeader>
                <FramePanel>
                  <Stepper
                    activeIndex={recoveryStep}
                    onStepChange={setRecoveryStep}
                    steps={[
                      {
                        id: "pick",
                        title: "选定快照",
                        description: "2026-12-26 02:30",
                        content: (
                          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                            <span>已加载最新加密增量包（128 篇文档 · 1.2 GB）。</span>
                            <Button size="sm" variant="primary" onClick={() => setRecoveryStep(1)}>
                              开始校验
                            </Button>
                          </div>
                        ),
                      },
                      {
                        id: "verify",
                        title: "离线解封校验",
                        description: "AES-256-GCM",
                        content: (
                          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                            <span>哈希校验与签名链验证通过，可进入沙盒试还原确认。</span>
                            <Button size="sm" variant="primary" onClick={() => setRecoveryStep(2)}>
                              完成演练
                            </Button>
                          </div>
                        ),
                      },
                      {
                        id: "done",
                        title: "演练通过",
                        description: "100% 可还原",
                        content: (
                          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                            <span>恢复演练已通过并记入本机审计日志，当前数据零变更。</span>
                            <Button size="sm" variant="secondary" onClick={() => setRecoveryStep(0)}>
                              重新演练
                            </Button>
                          </div>
                        ),
                      },
                    ]}
                  />
                </FramePanel>
              </Frame>
            </>
          ) : settingsCat === "secrets" ? (
            <Frame>
              <FrameHeader>
                <FrameTitle>密钥保险库与连接器凭证</FrameTitle>
                <FrameDescription>
                  所有外部 API 凭证均存于本机受控保险库，界面默认掩码不暴露明文。
                </FrameDescription>
              </FrameHeader>
              <FramePanel className="divide-y divide-border/70">
                <SettingsRow
                  title="Claude / 模型网关令牌"
                  description="仅用于受控协作执行器调用，按需临时显现。"
                  control={
                    <div className="w-64">
                      <SecretField
                        defaultValue="sk-ant-silan-4b91e0d2"
                        readOnly
                        onCopy={() => toastManager.add({ title: "已复制令牌", type: "success" })}
                      />
                    </div>
                  }
                />
                <SettingsRow
                  title="本机 MCP 连接器签名"
                  description="只读挂接日历与文件索引时用于本地握手。"
                  control={
                    <div className="w-64">
                      <CopyField
                        value="MCP-LOCAL-8834-F19A"
                        onCopy={() => toastManager.add({ title: "已复制本地签名", type: "info" })}
                      />
                    </div>
                  }
                />
              </FramePanel>
            </Frame>
          ) : settingsCat === "devices" ? (
            <Frame>
              <FrameHeader>
                <FrameTitle>跨设备安全协同</FrameTitle>
                <FrameDescription>
                  使用一次性配对码绑定可信个人设备，所有远程执行均留存归属水印。
                </FrameDescription>
              </FrameHeader>
              <FramePanel className="divide-y divide-border/70">
                <SettingsRow
                  title="一次性设备配对码"
                  description="10 分钟内有效，仅限同一局域网或加密隧道配对。"
                  control={
                    <div className="w-60">
                      <CopyField
                        value="PAIR-8492-K7M4"
                        onCopy={() => toastManager.add({ title: "已复制一次性配对码", type: "success" })}
                      />
                    </div>
                  }
                />
                <SettingsRow
                  title="允许可信终端远程唤醒整理"
                  description="开启后平板与手机端可委派本机整理草稿，外部发送仍需确认。"
                  control={
                    <Switch
                      checked={allowPeerRelay}
                      onCheckedChange={setAllowPeerRelay}
                      aria-label="允许可信终端远程唤醒整理"
                    />
                  }
                />
              </FramePanel>
              <FramePanel>
                <PropertyList
                  items={[
                    { id: "d1", label: "当前主设备", value: "MacBook Pro · 本机" },
                    { id: "d2", label: "已绑定终端", value: "iPad Air · 2 分钟前在线" },
                  ]}
                />
              </FramePanel>
            </Frame>
          ) : settingsCat === "spaces" ? (
            <Frame>
              <FrameHeader>
                <FrameTitle>空间边界与持续托付策略</FrameTitle>
                <FrameDescription>
                  所有限时授权默认到期自动收回，可随时在单空间内一键撤回。
                </FrameDescription>
              </FrameHeader>
              <FramePanel className="divide-y divide-border/70">
                <SettingsRow
                  title="授权到期自动收回"
                  description="限时托付在截止时间到达后自动失效，无需手动清理。"
                  control={
                    <Switch
                      checked={autoMandateExpire}
                      onCheckedChange={setAutoMandateExpire}
                      aria-label="授权到期自动收回"
                    />
                  }
                />
                <PropertyList
                  items={[
                    { id: "sp1", label: "活跃个人空间", value: "5 个" },
                    { id: "sp2", label: "生效中限时授权", value: "1 项（京都旅行 · 本周日到期）" },
                  ]}
                />
              </FramePanel>
            </Frame>
          ) : (
            <Frame>
              <FrameHeader>
                <FrameTitle>通用与界面偏好</FrameTitle>
                <FrameDescription>
                  保持 96% 纯中性秩序，按需微调排版密度与快捷键习惯。
                </FrameDescription>
              </FrameHeader>
              <FramePanel className="divide-y divide-border/70">
                <SettingsRow
                  title="高密度列表排版"
                  description="在合集表格与文档大纲中使用更紧凑的行高。"
                  control={
                    <Switch
                      checked={compactDensity}
                      onCheckedChange={setCompactDensity}
                      aria-label="高密度列表排版"
                    />
                  }
                />
                <PropertyList
                  items={[
                    { id: "g1", label: "界面语言", value: "简体中文" },
                    { id: "g2", label: "默认存储格式", value: "Markdown + 本地索引", mono: true },
                  ]}
                />
              </FramePanel>
            </Frame>
          )}
        </div>
      </section>
    </div>
  );
}
