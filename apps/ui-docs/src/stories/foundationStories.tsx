import { useRef, useState, type ReactNode } from "react";
import {
  Accordion, AccordionContent, AccordionItem, AccordionTrigger, ActionIcon, ActionIconGroup, Alert, AnimatedNumber,
  Avatar, AvatarGroup, BackBottom, Badge, Breadcrumb, Button, Checkbox, CheckboxGroup, CodeDiff, Combobox, ContextMenu,
  CopyButton, Descriptions, DiffStat, Divider, EditableText, ElapsedTime, FileTypeIcon, GlideMenu, Hotkey, HotkeyInput,
  IconButton, Input, OverlayModal, OverlaySheet, Popover, PopoverClose, PopoverContent, PopoverDescription, PopoverTitle,
  PopoverTrigger, Progress, ProgressiveBlur, QrCodeSvg, RadioGroup, ResizableHandle, ResizablePanel, ResizablePanelGroup,
  ScrollShadow, SearchBar, SegmentedControl, SelectField, SimpleTabs, Skeleton, Slider, Snippet, Switch, Tabs, TabsContent,
  TabsList, TabsTrigger, TextArea, Toc, TokenTag, Tooltip, useGroupRef,
  type AlertTone, type AvatarSize, type AvatarTone, type ComboboxOption, type ContextMenuEntry, type Layout,
  type SilanTone, type TabsSize, type TabsVariant, type TocHeadingItem,
} from "@silan/ui/core";
import { EMPTY_STATE_KINDS, Empty, EmptyStateIllustration, type EmptyStateKind } from "@silan/ui/brand";
import { Block, type SurfaceVariant } from "@silan/ui/workspace";
import {
  ArrowClockwise, ArrowCounterClockwise, Check, Copy, FileText, Folder, FolderOpen, GearSix, GitDiff, Info,
  LinkSimple, Lock, NotePencil, PencilSimple, Play, Plus, PushPin, ShieldCheck, Stop, Trash, WarningCircle, X,
} from "@silan/ui/icons";
import type { ComponentStoryEntry, MatrixCell, PropApiRow, StoryControlSpec } from "../lib/studioTypes";

const defineStory = <P extends Record<string, unknown>>(s: ComponentStoryEntry<P>) => s as unknown as ComponentStoryEntry;
const MATRIX_SLOTS = [
  { id: "default", label: "默认常态", hint: "Default" },
  { id: "hover", label: "悬停 / 交互提示态", hint: "Hover" },
  { id: "focus", label: "键盘聚焦 / 选中态", hint: "Focus" },
  { id: "disabled", label: "禁用 / 只读态", hint: "Disabled" },
  { id: "loading", label: "加载 / 运行流式态", hint: "Loading" },
  { id: "error", label: "异常 / 警示边界态", hint: "Error" },
  { id: "dense-zh", label: "长中文高密度文案", hint: "Dense CJK" },
  { id: "narrow-390", label: "390px 窄屏压力态", hint: "390px", narrow: true },
] as const;
type MatrixTuple = readonly [ReactNode, ReactNode, ReactNode, ReactNode, ReactNode, ReactNode, ReactNode, ReactNode];
const makeMatrix = (cells: MatrixTuple): readonly MatrixCell[] => MATRIX_SLOTS.map((s, i) => ({ ...s, node: cells[i] }));
const sel = (key: string, label: string, pairs: readonly [string, string][]): StoryControlSpec => ({
  key, label, kind: "select", options: pairs.map(([value, lbl]) => ({ value, label: lbl })),
});
const bool = (key: string, label: string): StoryControlSpec => ({ key, label, kind: "boolean" });
const txt = (key: string, label: string, placeholder?: string): StoryControlSpec => ({ key, label, kind: "text", placeholder });
const rng = (key: string, label: string, min: number, max: number, step = 1, unit?: string): StoryControlSpec => ({
  key, label, kind: "range", min, max, step, unit,
});
const api = (name: string, type: string, defaultValue: string, description: string): PropApiRow => ({ name, type, defaultValue, description });

const ALL_TONES: readonly SilanTone[] = ["neutral", "accent", "green", "amber", "red"];
const TONE_ZH: Record<SilanTone, string> = { neutral: "中性灰", accent: "勿忘我钴蓝", green: "正常通过", amber: "待确认提示", red: "警示边界" };
const SPACE_OPTIONS: readonly ComboboxOption[] = [
  { value: "studio", label: "摄影工作室空间", description: "秋季展览布展与纸质画册", badge: "本地" },
  { value: "podcast", label: "播客企划空间", description: "嘉宾采访提纲与剪辑进度", badge: "协作" },
  { value: "reading", label: "长期阅读空间", description: "书摘索引与跨年知识卡片", badge: "个人" },
  { value: "bookshop", label: "独立书店巡展", description: "场馆排期与导览物料清单", badge: "共享" },
  { value: "archive", label: "只读归档空间", description: "历史年度备忘（已锁定）", disabled: true },
];
const SAMPLE_BEFORE = `export const spacePolicy = {\n  maxFilesPerAction: 2,\n  requireApprovalOnExternal: true,\n  retainDraftOnConflict: false,\n  noteSyncMode: "manual",\n};`;
const SAMPLE_AFTER = `export const spacePolicy = {\n  maxFilesPerAction: 4,\n  requireApprovalOnExternal: true,\n  retainDraftOnConflict: true,\n  noteSyncMode: "quiet-receipt",\n  allowAtomicUndo: true,\n};`;
const SAMPLE_FILES = ["展览动线.md", "spacePolicy.ts", "预算核对.csv", "场馆图纸.pdf", "主视觉海报.png", "导览录音.mp3", "归档素材.zip", "本地目录/"] as const;
const TOC_HEADINGS: readonly TocHeadingItem[] = [
  { id: "sec-intro", text: "一、空间定位与核心原则", level: 1 },
  { id: "sec-boundary", text: "二、外部确认门禁边界", level: 1 },
  { id: "sec-sync", text: "本地优先与离线回执", level: 2 },
  { id: "sec-undo", text: "原子撤销与审计记录", level: 3 },
  { id: "sec-review", text: "三、长期记忆定期审阅", level: 1 },
];
const AVATAR_PEOPLE = [
  { name: "林溪", tone: "accent" as AvatarTone }, { name: "陈墨", tone: "neutral" as AvatarTone },
  { name: "白芷", tone: "neutral" as AvatarTone }, { name: "Alan Wu", tone: "accent" as AvatarTone }, { name: "何清", tone: "neutral" as AvatarTone },
] as const;

/* ── Compact Stateful Demo Components (hooks safely scoped) ──────────────── */

function EditableTagDemo({ tone, pill, mono, removable, disabled, label, notify }: { tone: SilanTone; pill: boolean; mono: boolean; removable: boolean; disabled: boolean; label: string; notify: (m: string) => void }) {
  const init = [{ id: "1", text: "本地优先", tone: "accent" as SilanTone }, { id: "2", text: "rev:0.5.2", tone: "neutral" as SilanTone, mono: true }, { id: "3", text: "已验证可逆", tone: "green" as SilanTone }, { id: "4", text: "待确认边界", tone: "amber" as SilanTone }];
  const [title, setTitle] = useState("秋季独立书店巡展 · 动态笔记索引");
  const [tags, setTags] = useState(init);
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-row border border-line-soft bg-canvas px-3 py-2">
        <div className="text-micro text-ink-4">原位编辑（点击或回车编辑，Esc 取消）</div>
        <EditableText value={title} disabled={disabled} mono={mono} onCommit={(v) => { setTitle(v); notify(`已更新标题：「${v}」`); }} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={tone} pill={pill} mono={mono}>{label || "当前徽章"}</Badge>
        {ALL_TONES.map((t) => <Badge key={t} tone={t} pill={pill} mono={mono}>{TONE_ZH[t]}</Badge>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {tags.map((it) => <TokenTag key={it.id} tone={it.tone} mono={mono || it.mono} leadingIcon={<Folder size={11.5} />} onRemove={removable && !disabled ? () => { setTags((c) => c.filter((x) => x.id !== it.id)); notify(`移除标签「${it.text}」`); } : undefined}>{it.text}</TokenTag>)}
        {tags.length < init.length && <Button size="xs" variant="quiet" onClick={() => setTags(init)}>恢复全部</Button>}
      </div>
    </div>
  );
}

function ResizableDemo({ orientation, withGrip, disabled }: { orientation: "horizontal" | "vertical"; withGrip: boolean; disabled: boolean }) {
  const groupRef = useGroupRef();
  const [layout, setLayout] = useState<Layout>({ left: 38, right: 62 });
  const a = Math.round(layout.left ?? 38);
  const b = Math.round(layout.right ?? 62);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-ink-3">
        <span className="font-mono tabular-nums">比例：{a}% / {b}%</span>
        <Button size="xs" variant="quiet" onClick={() => groupRef.current?.setLayout({ left: 38, right: 62 })}><ArrowCounterClockwise size={11.5} /><span>重置 38 / 62</span></Button>
      </div>
      <div className="h-48 overflow-hidden rounded-card border border-line bg-canvas">
        <ResizablePanelGroup key={orientation} groupRef={groupRef} orientation={orientation} disabled={disabled} onLayoutChanged={setLayout} className="h-full w-full">
          <ResizablePanel id="left" defaultSize="38%" minSize="22%"><div className="flex h-full flex-col justify-between bg-canvas p-3"><span className="text-ui font-medium text-ink">导航目录面板</span><span className="font-mono text-micro text-ink-4 tabular-nums">{a}%</span></div></ResizablePanel>
          <ResizableHandle withGrip={withGrip} disabled={disabled} />
          <ResizablePanel id="right" defaultSize="62%" minSize="28%"><div className="flex h-full flex-col justify-between bg-surface p-3"><div><div className="text-ui font-medium text-ink">主内容工作台</div><p className="mt-1 text-meta text-ink-3">拖拽中间发丝分隔柄，实时调整面板比例。</p></div><span className="font-mono text-micro text-accent-ink tabular-nums">{b}%</span></div></ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </div>
  );
}

function ScrollBlurDemo({ size, surface, unreadCount, compact, notify }: { size: number; surface: "page" | "surface" | "canvas"; unreadCount: number; compact: boolean; notify: (m: string) => void }) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [away, setAway] = useState(true);
  const [unread, setUnread] = useState(unreadCount);
  const rows = ["01 · 整理摄影工作室布展清单", "02 · 核对展厅灯光色温参数", "03 · 生成语音导览二维码牌", "04 · 确认独立书店巡展签售桌位", "05 · 归档观众问卷关键意见", "06 · 审阅纸质画册封面打样", "07 · 更新本周 Today 行程卡片", "08 · 发送场馆排期静默回执", "09 · 备份本地动态笔记快照"];
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 10;
    setAway(!atBottom);
    if (atBottom && unread > 0) setUnread(0);
  };
  return (
    <div className={`relative overflow-hidden rounded-card border border-line ${surface === "canvas" ? "bg-canvas" : surface === "page" ? "bg-page" : "bg-surface"}`}>
      <ProgressiveBlur edge="top" size={size} surface={surface} />
      <ScrollShadow ref={scrollRef} size={size} onScroll={onScroll} className="h-44 px-3 py-3">
        <div className="flex flex-col gap-1.5">{rows.map((r) => <div key={r} className="rounded-row border border-line-soft bg-canvas px-3 py-1.5 text-meta text-ink-2">{r}</div>)}</div>
      </ScrollShadow>
      <ProgressiveBlur edge="bottom" size={size} surface={surface} />
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
        <div className="pointer-events-auto">
          <BackBottom visible={away} unreadCount={unread || unreadCount} compact={compact} onClick={() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }); setAway(false); setUnread(0); notify("已平滑滚动至底部"); }} />
        </div>
      </div>
    </div>
  );
}

function BreadcrumbTocDemo({ showIcons, title, showLevel3, notify }: { showIcons: boolean; title: string; showLevel3: boolean; notify: (m: string) => void }) {
  const [activeId, setActiveId] = useState("sec-sync");
  const [pathIdx, setPathIdx] = useState(2);
  const crumbs = [
    { id: "root", label: "个人工作区", icon: showIcons ? <Folder size={13} /> : undefined },
    { id: "space", label: "摄影工作室空间", icon: showIcons ? <FolderOpen size={13} /> : undefined },
    { id: "note", label: "秋季展览执行手册.md", icon: showIcons ? <FileText size={13} /> : undefined },
  ].slice(0, pathIdx + 1).map((c, idx, arr) => ({ ...c, onClick: idx < arr.length - 1 ? () => { setPathIdx(idx); notify(`返回路径：${c.label}`); } : undefined }));
  const items = showLevel3 ? TOC_HEADINGS : TOC_HEADINGS.filter((h) => h.level < 3);
  const current = items.find((i) => i.id === activeId) ?? items[0];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-row border border-line bg-surface px-3 py-2">
        <Breadcrumb items={crumbs} />
        {pathIdx < 2 && <Button size="xs" variant="quiet" onClick={() => setPathIdx(2)}>恢复完整路径</Button>}
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[210px_minmax(0,1fr)]">
        <div className="rounded-card border border-line bg-surface p-3"><Toc title={title || undefined} items={items} activeId={activeId} onSelect={(id) => { setActiveId(id); notify(`跳转目录节点：${id}`); }} /></div>
        <div className="flex flex-col justify-between rounded-card border border-line bg-canvas p-4">
          <div><Badge tone="accent" mono>#{current?.id}</Badge><div className="mt-2 text-subhead font-medium text-ink">{current?.text}</div><p className="mt-1 text-meta leading-prose text-ink-2">点击左侧大纲条目，勿忘我钴蓝游标通过弹簧平滑定位。</p></div>
          <span className="mt-2 font-mono text-micro text-ink-4">level: H{current?.level ?? 1}</span>
        </div>
      </div>
    </div>
  );
}

function ContextGlideDemo({ showShortcuts, disableDanger, notify }: { showShortcuts: boolean; disableDanger: boolean; notify: (m: string) => void }) {
  const [lastAction, setLastAction] = useState("在下方瓷面卡片点击鼠标右键体验");
  const [picked, setPicked] = useState("动态笔记 · 展览动线");
  const entries: readonly ContextMenuEntry[] = [
    { kind: "label", label: "笔记快捷操作" },
    { id: "edit", label: "重命名标题", icon: <PencilSimple size={13.5} />, shortcut: showShortcuts ? "mod+r" : undefined, onSelect: () => { setLastAction("已触发：重命名标题"); notify("触发右键菜单：重命名"); } },
    { id: "pin", label: "置顶到空间顶部", icon: <PushPin size={13.5} />, shortcut: showShortcuts ? "mod+p" : undefined, onSelect: () => { setLastAction("已触发：置顶到空间顶部"); notify("触发右键菜单：置顶"); } },
    { id: "link", label: "复制本地引用链接", icon: <LinkSimple size={13.5} />, shortcut: showShortcuts ? "mod+shift+c" : undefined, onSelect: () => { setLastAction("已触发：复制本地引用链接"); notify("已复制引用链接"); } },
    { kind: "separator" },
    { id: "forget", label: "彻底遗忘此条记录", icon: <Trash size={13.5} />, tone: "danger", disabled: disableDanger, onSelect: () => { setLastAction("已触发：彻底遗忘确认"); notify("打开彻底遗忘确认门禁"); } },
  ];
  const rows = ["动态笔记 · 展览动线", "跟进承诺 · 灯光调试", "可复用流程 · 展前核查", "长期记忆 · 观众反馈"];
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <ContextMenu items={entries}>
        <div className="flex h-full min-h-36 cursor-context-menu flex-col justify-between rounded-card border border-dashed border-line-strong bg-surface p-4 hover:border-line-accent">
          <div><Badge tone="accent" pill>右键触发区</Badge><div className="mt-2 text-ui font-medium text-ink">在此区域点击鼠标右键</div><p className="mt-1 text-meta text-ink-3">.mat-glass-chrome 液态玻璃浮层，完整支持键盘导航。</p></div>
          <div className="mt-2 rounded-control bg-canvas px-2.5 py-1.5 text-micro text-ink-2">{lastAction}</div>
        </div>
      </ContextMenu>
      <div className="rounded-card border border-line bg-surface p-2.5">
        <div className="px-2 pb-1.5 text-micro text-ink-4">GlideMenu 弹簧滑移高亮列表</div>
        <GlideMenu className="flex flex-col gap-0.5">
          {rows.map((r) => <button key={r} data-menu-row type="button" onClick={() => { setPicked(r); notify(`选中：${r}`); }} className="relative z-10 flex h-8 w-full items-center justify-between rounded-row px-2.5 text-left text-ui text-ink"><span className="truncate">{r}</span>{picked === r && <Check size={12.5} className="shrink-0 text-accent-ink" />}</button>)}
        </GlideMenu>
      </div>
    </div>
  );
}

function InputsSuiteDemo({ tone, size, showCount, clearable, loading, error, disabled, notify }: { tone: "field" | "surface"; size: "sm" | "md"; showCount: boolean; clearable: boolean; loading: boolean; error: boolean; disabled: boolean; notify: (m: string) => void }) {
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("秋季摄影展 · 场馆布置");
  const [note, setNote] = useState("东侧入口预留 2.4 米通道，摆放低矮石材展台并张贴语音导览二维码。");
  return (
    <div className="flex flex-col gap-2.5">
      <SearchBar value={query} onChange={setQuery} onSubmit={(q) => notify(`搜索：${q || "（空）"}`)} shortcut="mod+k" size={size} tone={tone} loading={loading} disabled={disabled} placeholder="检索笔记、空间或记忆…" />
      <Input uiSize={size} tone={tone} disabled={disabled} value={title} onChange={(e) => setTitle(e.target.value)} aria-label="空间标题" />
      <TextArea value={note} onChange={(e) => setNote(e.target.value)} onClear={() => setNote("")} tone={tone} showCount={showCount} maxLength={140} clearable={clearable} error={error} disabled={disabled} placeholder="输入多行备注，高度随内容平滑增长…" />
    </div>
  );
}

function SelectionControlsDemo({ radioVariant, orientation, disabled, notify }: { radioVariant: "default" | "card"; orientation: "vertical" | "horizontal"; disabled: boolean; notify: (m: string) => void }) {
  const allKeys = ["notes", "calendar", "files"] as const;
  const [checked, setChecked] = useState<string[]>(["notes", "calendar"]);
  const [mode, setMode] = useState("ask");
  const [quietReceipt, setQuietReceipt] = useState(true);
  const [seg, setSeg] = useState<"day" | "week" | "month">("week");
  return (
    <div className="flex flex-col gap-3.5">
      <div className="rounded-row border border-line-soft bg-canvas p-3">
        <CheckboxGroup value={checked} allValues={allKeys} onValueChange={setChecked} orientation={orientation} disabled={disabled} ariaLabel="空间索引范围">
          <Checkbox parent label="全选本地索引范围" />
          <Checkbox value="notes" label="动态笔记" description="自动同步标题与段落大纲" />
          <Checkbox value="calendar" label="Today 日程" description="只读关联当日提醒" />
          <Checkbox value="files" label="挂载本地目录" description="按白名单按需读取" />
        </CheckboxGroup>
      </div>
      <RadioGroup value={mode} onValueChange={(v) => { setMode(v); notify(`确认策略已切至：${v}`); }} variant={radioVariant} orientation={orientation} disabled={disabled} ariaLabel="外发确认策略" options={[{ value: "ask", label: "外发前始终确认", description: "任何外部发送均停在确认门禁" }, { value: "quiet", label: "仅本地静默回执", description: "仅修改个人空间草稿并留痕" }]} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl options={["day", "week", "month"] as const} value={seg} labels={{ day: "日视图", week: "周视图", month: "月视图" }} onChange={setSeg} />
        <div className="flex items-center gap-2"><span className="text-meta text-ink-2">安静回执</span><Switch checked={quietReceipt} disabled={disabled} label="切换安静回执" onChange={setQuietReceipt} /></div>
      </div>
    </div>
  );
}

function SelectComboboxDemo({ size, tone, clearable, disabled, notify }: { size: "sm" | "md"; tone: "field" | "surface"; clearable: boolean; disabled: boolean; notify: (m: string) => void }) {
  const [primary, setPrimary] = useState("studio");
  const [single, setSingle] = useState("podcast");
  const [mounted, setMounted] = useState<string[]>(["studio", "reading"]);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1"><span className="text-micro text-ink-4">SelectField（单选下拉）</span><SelectField value={primary} size={size} tone={tone} disabled={disabled} ariaLabel="主工作空间" options={SPACE_OPTIONS.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled }))} onValueChange={(v) => { setPrimary(v); notify(`SelectField 选中：${v}`); }} /></div>
        <div className="flex flex-col gap-1"><span className="text-micro text-ink-4">Combobox（可检索单选）</span><Combobox options={SPACE_OPTIONS} value={single} size={size} tone={tone} clearable={clearable} disabled={disabled} placeholder="搜索空间…" onValueChange={(v) => { setSingle(v); notify(`单选空间：${v || "已清空"}`); }} /></div>
      </div>
      <div className="flex flex-col gap-1"><span className="text-micro text-ink-4">Combobox multiple（多选空间挂载 Chips）</span><Combobox multiple options={SPACE_OPTIONS} value={mounted} size={size} tone={tone} clearable={clearable} disabled={disabled} placeholder="搜索并挂载多个空间…" searchPlaceholder="继续添加…" onValueChange={(next) => { setMounted(next); notify(`当前挂载 ${next.length} 个空间`); }} /></div>
    </div>
  );
}

function SliderHotkeyDemo({ rangeMode, showValue, step, disabled, notify }: { rangeMode: boolean; showValue: boolean; step: number; disabled: boolean; notify: (m: string) => void }) {
  const [single, setSingle] = useState(64);
  const [range, setRange] = useState<readonly [number, number]>([20, 75]);
  const [keys, setKeys] = useState<string[]>(["Meta", "Shift", "K"]);
  return (
    <div className="flex flex-col gap-3.5">
      {rangeMode ? <Slider value={range} onValueChange={setRange} min={0} max={100} step={step} disabled={disabled} label="上下文预算区间（双端滑块）" showValue={showValue} formatValue={(v) => `${v}%`} />
        : <Slider value={single} onValueChange={setSingle} min={0} max={100} step={step} disabled={disabled} label="记忆召回阈值（单值滑块）" showValue={showValue} formatValue={(v) => `${v}%`} />}
      <div className="flex flex-col gap-1"><span className="text-micro text-ink-4">HotkeyInput（点击录制组合键，Esc 取消，Backspace 清除）</span><HotkeyInput value={keys} disabled={disabled} onChange={(next) => { setKeys(next); notify(next.length ? `已录制：${next.join(" + ")}` : "已清除快捷键"); }} /></div>
    </div>
  );
}

function TimingNumberDemo({ running, prefix, stepDelta }: { running: boolean; prefix: string; stepDelta: number }) {
  const [live, setLive] = useState(running);
  const [startedAt, setStartedAt] = useState(() => Date.now() - 18400);
  const [count, setCount] = useState(1280);
  const active = running || live;
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-line bg-surface p-4">
      <div className="flex flex-col gap-1.5">
        <span className="text-micro text-ink-4">ElapsedTime · IBM Plex Mono 400</span>
        <div className="flex items-center gap-2">
          <ElapsedTime running={active} startedAtMs={active ? startedAt : undefined} elapsedMs={active ? undefined : 18420} prefix={prefix || undefined} className="text-ui text-ink" />
          <Button size="xs" variant="secondary" onClick={() => { if (!live) setStartedAt(Date.now()); setLive((v) => !v); }}>{live ? <Stop size={11.5} /> : <Play size={11.5} />}<span>{live ? "暂停" : "开始"}</span></Button>
          <Button size="xs" variant="quiet" onClick={() => setStartedAt(Date.now())}>归零</Button>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-micro text-ink-4">AnimatedNumber · 物理弹簧计数</span>
        <div className="flex items-center gap-2">
          <span className="font-mono text-title text-ink"><AnimatedNumber value={count} format={(n) => `${Math.round(n).toLocaleString()} 字`} /></span>
          <Button size="xs" variant="secondary" onClick={() => setCount((c) => Math.max(0, c - stepDelta))}>-{stepDelta}</Button>
          <Button size="xs" variant="primary" onClick={() => setCount((c) => c + stepDelta)}>+{stepDelta}</Button>
        </div>
      </div>
    </div>
  );
}

function AlertProgressDemo({ tone, progress, indeterminate, compact, dismissible, notify }: { tone: AlertTone; progress: number; indeterminate: boolean; compact: boolean; dismissible: boolean; notify: (m: string) => void }) {
  const [alertKey, setAlertKey] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const pTone: SilanTone = tone === "danger" ? "red" : tone === "info" ? "neutral" : tone;
  return (
    <div className="flex flex-col gap-3">
      {dismissed ? (
        <div className="flex items-center justify-between rounded-row border border-dashed border-line-strong bg-canvas px-3 py-2 text-meta text-ink-3"><span>横幅已关闭</span><Button size="xs" variant="quiet" onClick={() => { setDismissed(false); setAlertKey((k) => k + 1); }}>重新显示</Button></div>
      ) : (
        <Alert key={alertKey} tone={tone} compact={compact} dismissible={dismissible} title="本地索引与外发门禁均保持就绪" description="所有文档修订均先在本地写入并留存回执，对外发送前将停在确认门禁。" action={<Button size="xs" variant="secondary" onClick={() => notify("打开门禁策略")}>查看边界</Button>} onDismiss={() => setDismissed(true)} />
      )}
      <Progress value={indeterminate ? null : progress} tone={pTone} label="本地向量索引与语义同步" showValue />
      <div className="flex items-center gap-3 rounded-card border border-line bg-surface p-3"><Skeleton variant="circle" width={36} /><div className="min-w-0 flex-1 space-y-2"><Skeleton variant="text" lines={2} /><Skeleton variant="block" height={22} /></div></div>
    </div>
  );
}

function OverlaysPopoverDemo({ sheetSide, modalAlign, popoverSide, notify }: { sheetSide: "left" | "right"; modalAlign: "center" | "top"; popoverSide: "bottom" | "top" | "left" | "right"; notify: (m: string) => void }) {
  const [modalOpen, setModalOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2.5 rounded-card border border-line bg-surface p-4">
      <Tooltip content="Base UI Dialog · 焦点锁定与 Esc 安全恢复"><Button variant="primary" size="sm" onClick={() => setModalOpen(true)}>打开 OverlayModal</Button></Tooltip>
      <Tooltip content="滑动手势侧边抽屉，z-50 置于遮罩之上"><Button variant="secondary" size="sm" onClick={() => setSheetOpen(true)}>打开 OverlaySheet ({sheetSide})</Button></Tooltip>
      <Popover>
        <PopoverTrigger render={<Button variant="secondary" size="sm">打开 Popover 气泡</Button>} />
        <PopoverContent side={popoverSide} className="w-64">
          <div className="flex items-start justify-between gap-2"><PopoverTitle>空间隐私边界摘要</PopoverTitle><PopoverClose aria-label="关闭气泡"><X size={12.5} /></PopoverClose></div>
          <PopoverDescription>当前空间仅允许读取指定本地目录，外发请求均需二次确认。</PopoverDescription>
        </PopoverContent>
      </Popover>
      <OverlayModal open={modalOpen} align={modalAlign} label="模态弹窗示例" onClose={() => setModalOpen(false)}>
        <div className="flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between gap-2"><h3 className="text-subhead font-medium text-ink">OverlayModal 液态玻璃模态</h3><IconButton size="xs" aria-label="关闭弹窗" onClick={() => setModalOpen(false)}><X size={14} /></IconButton></div>
          <p className="text-ui leading-prose text-ink-2">支持嵌套弹窗顶层 Esc 关闭与触发按钮焦点自动恢复。</p>
          <div className="flex justify-end gap-2"><Button variant="quiet" onClick={() => setModalOpen(false)}>取消</Button><Button variant="primary" onClick={() => { setModalOpen(false); notify("已确认模态弹窗操作"); }}>确认继续</Button></div>
        </div>
      </OverlayModal>
      <OverlaySheet open={sheetOpen} side={sheetSide} label="侧边抽屉示例" onClose={() => setSheetOpen(false)}>
        <div className="mat-sheet flex h-full w-80 max-w-full flex-col justify-between rounded-sheet p-4">
          <div className="flex flex-col gap-2"><div className="flex items-center justify-between"><span className="text-ui font-medium text-ink">OverlaySheet · {sheetSide === "left" ? "左侧" : "右侧"}</span><IconButton size="xs" aria-label="关闭抽屉" onClick={() => setSheetOpen(false)}><X size={14} /></IconButton></div><p className="text-meta leading-prose text-ink-2">适配桌面侧栏与 390px 移动端单手滑出，关闭时无跳动归还焦点。</p></div>
          <Button variant="secondary" onClick={() => setSheetOpen(false)}>关闭抽屉</Button>
        </div>
      </OverlaySheet>
    </div>
  );
}

/* ── 21 Foundation Stories (Groups 1..6) ─────────────────────────────────── */

export const FOUNDATION_STORIES: readonly ComponentStoryEntry[] = [
  /* Group 1: general (3) */
  defineStory({
    id: "button", name: "Button, IconButton, ActionIcon, ActionIconGroup", titleZh: "按钮与工具栏图标组",
    category: "general", importPath: "@silan/ui/core", summary: "6px 建筑圆角按钮体系，覆盖五种语义变体、加载锁定、圆形/方角图标按钮及工具栏分组。", keywords: ["button", "iconbutton", "actionicon", "按钮", "工具栏"],
    initialProps: { variant: "primary" as "primary" | "secondary" | "ghost" | "quiet" | "danger", size: "sm" as "xs" | "sm" | "md", loading: false, disabled: false, label: "确认并写入" },
    controls: [sel("variant", "语义变体", [["primary", "主按钮 primary"], ["secondary", "次按钮 secondary"], ["ghost", "幽灵 ghost"], ["quiet", "静默 quiet"], ["danger", "警示 danger"]]), sel("size", "尺寸规格", [["xs", "xs (24px)"], ["sm", "sm (28px)"], ["md", "md (32px)"]]), bool("loading", "加载中 loading"), bool("disabled", "禁用 disabled"), txt("label", "按钮文案")],
    api: [api("variant", '"primary" | "secondary" | "ghost" | "quiet" | "danger"', '"secondary"', "按钮层级与语义"), api("size", '"xs" | "sm" | "md"', '"sm"', "高度规格，移动端自动保障 40px 触控热区"), api("loading", "boolean", "false", "显示微旋转指示器并阻止重复点击"), api("tooltip", "ReactNode", "undefined", "ActionIcon 内置 Base UI 悬停提示")],
    renderPreview: (p, ctx) => (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant={p.variant} size={p.size} loading={p.loading} disabled={p.disabled} onClick={() => ctx.notify(`触发：${p.label}`)}><Check size={13} weight="bold" /><span>{p.label || "确认并写入"}</span></Button>
          <Button variant="secondary" size={p.size} disabled={p.disabled} onClick={() => ctx.notify("次级操作")}>稍后处理</Button>
          <Button variant="quiet" size={p.size} disabled={p.disabled} onClick={() => ctx.notify("取消操作")}>取消</Button>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <IconButton size={p.size} shape="round" active disabled={p.disabled} aria-label="新建动态笔记" onClick={() => ctx.notify("圆形 IconButton")}><NotePencil size={15} /></IconButton>
          <IconButton size={p.size} shape="control" disabled={p.disabled} aria-label="空间设置" onClick={() => ctx.notify("方角 IconButton")}><GearSix size={15} /></IconButton>
          <ActionIconGroup variant="porcelain">
            <ActionIcon size={p.size} loading={p.loading} disabled={p.disabled} tooltip="快速编辑" icon={<PencilSimple size={14} />} onClick={() => ctx.notify("编辑")} />
            <ActionIcon size={p.size} disabled={p.disabled} tooltip="复制链接" icon={<Copy size={14} />} onClick={() => ctx.notify("复制")} />
            <ActionIcon size={p.size} disabled={p.disabled} tooltip="重新同步" icon={<ArrowClockwise size={14} />} onClick={() => ctx.notify("同步")} />
          </ActionIconGroup>
        </div>
      </div>
    ),
    renderMatrix: (ctx) => makeMatrix([
      <div className="flex gap-2"><Button variant="primary">确认</Button><Button variant="secondary">取消</Button></div>,
      <div className="flex gap-2"><Button variant="secondary" className="bg-inset">悬停态</Button><ActionIcon variant="porcelain" tooltip="编辑" icon={<PencilSimple size={14} />} /></div>,
      <Button variant="primary" className="ring-2 ring-ring-accent ring-offset-2 ring-offset-page">聚焦主按钮</Button>,
      <div className="flex gap-2"><Button variant="primary" disabled>不可提交</Button><Button variant="secondary" disabled>已锁定</Button></div>,
      <div className="flex gap-2"><Button variant="primary" loading>写入中</Button><ActionIcon loading variant="porcelain" aria-label="处理中" /></div>,
      <Button variant="danger" onClick={() => ctx.notify("警示动作")}><WarningCircle size={13} /><span>彻底遗忘条目</span></Button>,
      <Button variant="primary">确认将四份秋季展览动态笔记修订同步至个人空间</Button>,
      <div className="flex items-center gap-1.5"><Button variant="primary" size="xs">确认</Button><ActionIconGroup><ActionIcon size="xs" icon={<Copy size={12.5} />} aria-label="复制" /><ActionIcon size="xs" icon={<Plus size={12.5} />} aria-label="新增" /></ActionIconGroup></div>,
    ]),
    buildCode: (p) => `import { Button, IconButton, ActionIcon, ActionIconGroup } from "@silan/ui/core";\nimport { Check } from "@silan/ui/icons";\n\n<Button variant="${p.variant}" size="${p.size}"${p.loading ? " loading" : ""}${p.disabled ? " disabled" : ""}>\n  <Check size={13} weight="bold" />\n  <span>${p.label}</span>\n</Button>`,
  }),

  defineStory({
    id: "copy-snippet", name: "CopyButton, Snippet, Hotkey", titleZh: "命令片段、复制按钮与快捷键帽",
    category: "general", importPath: "@silan/ui/core", summary: "防抖动等宽复制按钮、瓷白命令片段条与 IBM Plex Mono 400 键盘按键帽。", keywords: ["copy", "snippet", "hotkey", "kbd", "复制", "快捷键"],
    initialProps: { symbol: "$", code: "pnpm add @silan/ui", iconOnly: false, size: "sm" as "xs" | "sm", keys: "mod+k" },
    controls: [txt("symbol", "命令前缀 symbol"), txt("code", "命令片段 code"), bool("iconOnly", "CopyButton 仅图标"), sel("size", "按钮尺寸", [["xs", "xs"], ["sm", "sm"]]), sel("keys", "快捷键预览", [["mod+k", "⌘ K"], ["mod+shift+p", "⌘ ⇧ P"], ["alt+enter", "⌥ ↵"], ["esc", "Esc"]])],
    api: [api("text / code", "string", '""', "待复制文本或命令内容"), api("iconOnly", "boolean", "false", "CopyButton 仅图标模式"), api("symbol", "string | null", "undefined", "Snippet 命令前缀符号"), api("keys", "string | readonly string[]", "undefined", "Hotkey 组合键如 mod+k")],
    renderPreview: (p, ctx) => (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2"><Snippet label="安装" symbol={p.symbol || undefined} code={p.code} onCopied={(ok) => ctx.notify(ok ? "已复制命令" : "复制失败")} className="min-w-0 flex-1" /><CopyButton text={p.code} size={p.size} iconOnly={p.iconOnly} onCopied={(ok) => ctx.notify(ok ? "已复制文本" : "复制失败")} /></div>
        <div className="flex flex-wrap items-center gap-4 rounded-row border border-line-soft bg-canvas px-3 py-2 text-meta text-ink-3"><span className="inline-flex items-center gap-1.5"><span>当前组合</span><Hotkey keys={p.keys} size={p.size} /></span><span className="inline-flex items-center gap-1.5"><span>全局检索</span><Hotkey keys="mod+k" size="xs" /></span><span className="inline-flex items-center gap-1.5"><span>收起浮层</span><Hotkey keys="esc" size="xs" /></span></div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <Snippet symbol="$" code="pnpm --filter @silan/ui test" />,
      <div className="flex items-center gap-2"><CopyButton text="silan" label="复制指令" className="bg-hover text-ink" /><Hotkey keys="mod+enter" /></div>,
      <Snippet code="import { Button } from '@silan/ui/core'" className="ring-2 ring-ring-accent" />,
      <div className="flex items-center gap-2"><CopyButton text="" disabled /><Snippet code="" /></div>,
      <div className="flex items-center gap-2"><Snippet label="同步中" code="silan sync --local" /><Badge tone="accent">运行中</Badge></div>,
      <div className="flex items-center gap-2 text-meta text-red"><CopyButton text="denied" failedLabel="复制受限" /><span>剪贴板权限受限</span></div>,
      <Snippet label="路径" code="/Users/linxi/Documents/秋季独立摄影展筹备与画册印前核对清单/manifest.json" />,
      <div className="flex items-center justify-between gap-2"><Snippet code="silan status" className="flex-1" /><Hotkey keys="mod+k" size="xs" /></div>,
    ]),
    buildCode: (p) => `import { Snippet, CopyButton, Hotkey } from "@silan/ui/core";\n\n<Snippet symbol="${p.symbol}" code="${p.code}" />\n<CopyButton text="${p.code}" size="${p.size}"${p.iconOnly ? " iconOnly" : ""} />\n<Hotkey keys="${p.keys}" />`,
  }),

  defineStory({
    id: "editable-tag", name: "EditableText, TokenTag, Badge", titleZh: "原位编辑、元数据标签与徽章",
    category: "general", importPath: "@silan/ui/core", summary: "IME 安全回车提交的原位编辑文本、可移除瓷面胶囊标签及五档克制语义徽章。", keywords: ["editable", "tokentag", "badge", "编辑", "标签", "徽章"],
    initialProps: { tone: "accent" as SilanTone, pill: true, mono: false, removable: true, disabled: false, label: "勿忘我钴蓝" },
    controls: [sel("tone", "徽章语义", ALL_TONES.map((t) => [t, `${t} · ${TONE_ZH[t]}`])), bool("pill", "全圆胶囊 pill"), bool("mono", "等宽字体 mono"), bool("removable", "标签可移除"), bool("disabled", "只读禁用"), txt("label", "主徽章文案")],
    api: [api("onCommit", "(next: string) => void", "undefined", "EditableText 回车或失焦提交回调"), api("tone", '"neutral" | "accent" | "green" | "amber" | "red"', '"neutral"', "TokenTag 与 Badge 共享五档语义色"), api("onRemove", "() => void", "undefined", "TokenTag 传入后渲染关闭按钮"), api("pill", "boolean", "false", "Badge 切换圆角块或全圆胶囊")],
    renderPreview: (p, ctx) => <EditableTagDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <div className="flex flex-wrap items-center gap-1.5"><EditableText value="播客企划空间" /><Badge tone="accent" pill>活跃</Badge></div>,
      <TokenTag tone="accent" onRemove={() => undefined}>悬停可关闭标签</TokenTag>,
      <Badge tone="accent" className="ring-2 ring-ring-accent">键盘聚焦徽章</Badge>,
      <div className="flex items-center gap-2"><EditableText value="只读归档标题" disabled /><Badge tone="neutral">锁定</Badge></div>,
      <div className="flex items-center gap-2"><Badge tone="accent" pill>同步修订中…</Badge><TokenTag mono>epoch:24</TokenTag></div>,
      <div className="flex items-center gap-2"><Badge tone="red">凭据拦截</Badge><TokenTag tone="amber">超出预算</TokenTag></div>,
      <TokenTag tone="neutral" onRemove={() => undefined}>秋季摄影展布展动线调整与场馆灯光色温核对记录</TokenTag>,
      <div className="flex flex-wrap items-center gap-1.5"><EditableText value="390px 原位标题" /><TokenTag size="xs" mono>daily:10-18</TokenTag></div>,
    ]),
    buildCode: (p) => `import { EditableText, TokenTag, Badge } from "@silan/ui/core";\n\n<EditableText value="秋季展览空间" onCommit={(v) => {}} />\n<Badge tone="${p.tone}"${p.pill ? " pill" : ""}${p.mono ? " mono" : ""}>${p.label}</Badge>\n<TokenTag tone="${p.tone}"${p.removable ? " onRemove={() => {}}" : ""}>本地优先</TokenTag>`,
  }),

  /* Group 2: layout (3) */
  defineStory({
    id: "divider-block", name: "Divider, Block", titleZh: "发丝分隔线与瓷面容器",
    category: "layout", importPath: "@silan/ui/core", summary: "基于 Base UI Separator 的水平/垂直发丝分隔线，搭配 1:1 映射 materials.css 的 Block 表面容器。", keywords: ["divider", "separator", "block", "surface", "分隔线", "容器"],
    initialProps: { surface: "porcelain" as SurfaceVariant, padding: "default" as "none" | "compact" | "default", labelAlign: "center" as "start" | "center" | "end", subtle: false, label: "今日重点" },
    controls: [sel("surface", "Block 材质", [["porcelain", "porcelain 瓷面"], ["subtle", "subtle 轻面"], ["inset", "inset 内凹"], ["dashed", "dashed 虚线"], ["glass", "glass 浮动页"]]), sel("padding", "内边距", [["none", "none"], ["compact", "compact"], ["default", "default"]]), sel("labelAlign", "标签对齐", [["start", "左对齐 start"], ["center", "居中 center"], ["end", "右对齐 end"]]), bool("subtle", "柔光发丝 subtle"), txt("label", "分隔标签")],
    api: [api("orientation", '"horizontal" | "vertical"', '"horizontal"', "Divider 方向"), api("label / labelAlign", 'ReactNode / "start" | "center" | "end"', "undefined / center", "水平分隔线编辑式标签"), api("surface", '"porcelain" | "subtle" | "inset" | "dashed" | "glass"', '"porcelain"', "Block 材质表面（@silan/ui/workspace）"), api("padding", '"none" | "compact" | "default"', '"default"', "Block 预设留白")],
    renderPreview: (p) => (
      <div className="flex flex-col gap-3">
        <Block surface={p.surface} padding={p.padding}><div className="text-ui font-medium text-ink">Block · surface="{p.surface}"</div><p className="mt-1 text-meta text-ink-3">单一语义表面阶梯，杜绝“卡片套卡片”视觉噪声。</p></Block>
        <Divider label={p.label || undefined} labelAlign={p.labelAlign} subtle={p.subtle} />
        <div className="flex items-center gap-3 rounded-row border border-line bg-surface px-3 py-2 text-meta text-ink-2"><span>本地目录</span><Divider orientation="vertical" subtle={p.subtle} /><span>动态笔记</span><Divider orientation="vertical" subtle={p.subtle} /><span>安全边界</span></div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <Block surface="porcelain" padding="compact"><span className="text-meta">porcelain 瓷面容器</span></Block>,
      <Block surface="subtle" padding="compact" className="hover:border-line-strong"><span className="text-meta">subtle 次级轻面</span></Block>,
      <Block surface="glass" padding="compact" className="ring-2 ring-ring-accent"><span className="text-meta">glass 聚焦浮页</span></Block>,
      <Block surface="dashed" padding="compact" className="opacity-60"><span className="text-meta text-ink-3">dashed 空槽位</span></Block>,
      <div className="space-y-2"><Divider label="同步中…" /><Block surface="inset" padding="compact"><span className="text-meta text-ink-3">读取本地索引</span></Block></div>,
      <Block surface="inset" padding="compact" className="border border-line-danger"><span className="text-meta text-red">容器边界越权告警</span></Block>,
      <Divider label="二零二六年十月 · 秋季独立书店巡展完整记录" labelAlign="start" />,
      <div className="flex items-center gap-2 text-meta"><span>空间</span><Divider orientation="vertical" /><span>笔记</span><Divider orientation="vertical" /><span>日程</span></div>,
    ]),
    buildCode: (p) => `import { Divider } from "@silan/ui/core";\nimport { Block } from "@silan/ui/workspace";\n\n<Block surface="${p.surface}" padding="${p.padding}">内容区</Block>\n<Divider label="${p.label}" labelAlign="${p.labelAlign}"${p.subtle ? " subtle" : ""} />`,
  }),

  defineStory({
    id: "resizable-panels", name: "ResizablePanelGroup, ResizablePanel, ResizableHandle", titleZh: "可拖拽分栏面板",
    category: "layout", importPath: "@silan/ui/core", summary: "封装 react-resizable-panels v4，支持水平/垂直双轴实时拖拽、发丝握点与键盘无障碍调节。", keywords: ["resizable", "split", "panel", "layout", "分栏", "拖拽"],
    initialProps: { orientation: "horizontal" as "horizontal" | "vertical", withGrip: true, disabled: false },
    controls: [sel("orientation", "分栏方向", [["horizontal", "水平左右"], ["vertical", "垂直上下"]]), bool("withGrip", "显示触感握点 withGrip"), bool("disabled", "锁定分栏 disabled")],
    api: [api("orientation", '"horizontal" | "vertical"', '"horizontal"', "分栏排布方向"), api("defaultSize / minSize", 'string ("38%") | number (px)', "auto", "v4 百分比请传字符串，数字按像素解释"), api("withGrip", "boolean", "false", "在分隔柄居中渲染三点微握柄"), api("onLayoutChanged", "(layout: Layout) => void", "undefined", "拖拽后返回各 Panel 实时占比")],
    renderPreview: (p) => <ResizableDemo {...p} />,
    renderMatrix: () => makeMatrix([
      <div className="h-20 overflow-hidden rounded-row border border-line"><ResizablePanelGroup><ResizablePanel defaultSize="40%" className="bg-canvas p-2 text-micro">左栏</ResizablePanel><ResizableHandle /><ResizablePanel defaultSize="60%" className="bg-surface p-2 text-micro">右栏</ResizablePanel></ResizablePanelGroup></div>,
      <div className="h-20 overflow-hidden rounded-row border border-line"><ResizablePanelGroup><ResizablePanel defaultSize="45%" className="bg-canvas p-2 text-micro">目录</ResizablePanel><ResizableHandle withGrip /><ResizablePanel defaultSize="55%" className="bg-surface p-2 text-micro">正文</ResizablePanel></ResizablePanelGroup></div>,
      <div className="h-20 overflow-hidden rounded-row border border-line ring-2 ring-ring-accent"><ResizablePanelGroup><ResizablePanel defaultSize="50%" className="bg-canvas p-2 text-micro">聚焦 A</ResizablePanel><ResizableHandle withGrip /><ResizablePanel defaultSize="50%" className="bg-surface p-2 text-micro">聚焦 B</ResizablePanel></ResizablePanelGroup></div>,
      <div className="h-20 overflow-hidden rounded-row border border-line opacity-55"><ResizablePanelGroup disabled><ResizablePanel defaultSize="50%" className="bg-canvas p-2 text-micro">已锁定</ResizablePanel><ResizableHandle disabled /><ResizablePanel defaultSize="50%" className="bg-surface p-2 text-micro">只读</ResizablePanel></ResizablePanelGroup></div>,
      <div className="h-20 overflow-hidden rounded-row border border-line"><ResizablePanelGroup orientation="vertical"><ResizablePanel defaultSize="50%" className="bg-canvas p-2 text-micro">上栏 · 思考流</ResizablePanel><ResizableHandle withGrip /><ResizablePanel defaultSize="50%" className="bg-surface p-2 text-micro">下栏 · 输出</ResizablePanel></ResizablePanelGroup></div>,
      <div className="h-20 overflow-hidden rounded-row border border-line-danger"><ResizablePanelGroup><ResizablePanel defaultSize="35%" className="bg-red-tint p-2 text-micro text-red">冲突旧版</ResizablePanel><ResizableHandle /><ResizablePanel defaultSize="65%" className="bg-surface p-2 text-micro">本地新版</ResizablePanel></ResizablePanelGroup></div>,
      <div className="h-20 overflow-hidden rounded-row border border-line"><ResizablePanelGroup><ResizablePanel defaultSize="42%" className="bg-canvas p-2 text-micro">秋季摄影展目录与场馆资料</ResizablePanel><ResizableHandle withGrip /><ResizablePanel defaultSize="58%" className="bg-surface p-2 text-micro">动态笔记全文共编区</ResizablePanel></ResizablePanelGroup></div>,
      <div className="h-24 overflow-hidden rounded-row border border-line"><ResizablePanelGroup orientation="vertical"><ResizablePanel defaultSize="50%" className="bg-canvas p-2 text-micro">390px 顶部</ResizablePanel><ResizableHandle withGrip /><ResizablePanel defaultSize="50%" className="bg-surface p-2 text-micro">390px 底部</ResizablePanel></ResizablePanelGroup></div>,
    ]),
    buildCode: (p) => `import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@silan/ui/core";\n\n<ResizablePanelGroup orientation="${p.orientation}"${p.disabled ? " disabled" : ""}>\n  <ResizablePanel id="left" defaultSize="38%" minSize="22%">左侧</ResizablePanel>\n  <ResizableHandle${p.withGrip ? " withGrip" : ""} />\n  <ResizablePanel id="right" defaultSize="62%" minSize="28%">右侧</ResizablePanel>\n</ResizablePanelGroup>`,
  }),

  defineStory({
    id: "scroll-blur", name: "ScrollShadow, ProgressiveBlur, BackBottom", titleZh: "滚动渐隐、光学羽化与回底浮钮",
    category: "layout", importPath: "@silan/ui/core", summary: "自动检测溢出的 mask 滚动阴影、贴合瓷面的边缘光学羽化，以及带未读计数的液态玻璃回底胶囊。", keywords: ["scroll", "blur", "backbottom", "滚动", "渐隐", "回底"],
    initialProps: { size: 28, surface: "surface" as "page" | "surface" | "canvas", unreadCount: 3, compact: false },
    controls: [rng("size", "羽化像素 size", 12, 44, 4, "px"), sel("surface", "融合背景 surface", [["surface", "surface 瓷面"], ["canvas", "canvas 画布"], ["page", "page 页底"]]), rng("unreadCount", "未读计数", 0, 12, 1), bool("compact", "紧凑回底按钮")],
    api: [api("orientation / size", '"vertical" | "horizontal" / number', '"vertical" / 24', "ScrollShadow 溢出检测方向与渐隐宽度"), api("edge / surface", '"top"|"bottom"|"left"|"right" / "page"|"surface"|"canvas"', "required / page", "ProgressiveBlur 贴边方向与语义底色"), api("visible / unreadCount", "boolean / number", "required / undefined", "BackBottom 显隐与未读微标")],
    renderPreview: (p, ctx) => <ScrollBlurDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <BackBottom visible onClick={() => undefined} />,
      <BackBottom visible unreadCount={5} onClick={() => undefined} />,
      <BackBottom visible label="跳至最新" className="ring-2 ring-ring-accent" onClick={() => undefined} />,
      <div className="opacity-45"><BackBottom visible compact onClick={() => undefined} /></div>,
      <div className="relative h-20 overflow-hidden rounded-row border border-line bg-surface p-2"><div className="space-y-1 text-micro text-ink-2"><div>流式记录 #1</div><div>流式记录 #2</div><div>流式记录 #3</div></div><ProgressiveBlur edge="bottom" surface="surface" size={24} /></div>,
      <BackBottom visible label="查看 2 条异常回执" unreadCount={2} onClick={() => undefined} />,
      <BackBottom visible label="回到秋季展览实时协作流底部" unreadCount={99} onClick={() => undefined} />,
      <div className="flex justify-center"><BackBottom visible compact unreadCount={4} onClick={() => undefined} /></div>,
    ]),
    buildCode: (p) => `import { ScrollShadow, ProgressiveBlur, BackBottom } from "@silan/ui/core";\n\n<div className="relative">\n  <ProgressiveBlur edge="top" size={${p.size}} surface="${p.surface}" />\n  <ScrollShadow size={${p.size}} className="h-44">{/* items */}</ScrollShadow>\n  <BackBottom visible unreadCount={${p.unreadCount}}${p.compact ? " compact" : ""} onClick={() => {}} />\n</div>`,
  }),

  /* Group 3: navigation (4) */
  defineStory({
    id: "tabs", name: "Tabs, SimpleTabs", titleZh: "无障碍标签页与弹簧指示器",
    category: "navigation", importPath: "@silan/ui/core", summary: "基于 Base UI Tabs + Motion layoutId 弹簧滑动，提供下划线、胶囊与分段三种克制变体。", keywords: ["tabs", "simpletabs", "navigation", "标签页", "切换"],
    initialProps: { variant: "underline" as TabsVariant, size: "md" as TabsSize, orientation: "horizontal" as "horizontal" | "vertical" },
    controls: [sel("variant", "外观变体", [["underline", "下划线 underline"], ["pill", "胶囊 pill"], ["segmented", "分段 segmented"]]), sel("size", "尺寸规格", [["sm", "sm"], ["md", "md"]]), sel("orientation", "排布方向", [["horizontal", "水平"], ["vertical", "垂直"]])],
    api: [api("variant", '"underline" | "pill" | "segmented"', '"underline"', "三种瓷面标签页样式"), api("size", '"sm" | "md"', '"md"', "标签高度与字号"), api("orientation", '"horizontal" | "vertical"', '"horizontal"', "水平顶栏或垂直侧栏导航"), api("items", "readonly TabItem[]", "required (SimpleTabs)", "声明式标签数组，支持 icon 与 badge")],
    renderPreview: (p) => (
      <div className="rounded-card border border-line bg-surface p-4">
        <SimpleTabs variant={p.variant} size={p.size} orientation={p.orientation} defaultValue="notes" items={[
          { value: "notes", label: "动态笔记", icon: <NotePencil size={13.5} />, badge: <Badge tone="accent" mono>4</Badge>, content: <p className="text-ui leading-prose text-ink-2">当前空间包含 4 篇本地动态笔记，支持段落级共编与原子撤销。</p> },
          { value: "boundary", label: "安全边界", icon: <ShieldCheck size={13.5} />, content: <p className="text-ui leading-prose text-ink-2">所有外发请求与目录越界均由确认门禁拦截。</p> },
          { value: "history", label: "修订记录", icon: <GitDiff size={13.5} />, content: <p className="text-ui leading-prose text-ink-2">最近 7 天共保留 12 条安静回执，可一键回退。</p> },
          { value: "locked", label: "归档区", disabled: true, content: null },
        ]} />
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <SimpleTabs variant="underline" size="sm" items={[{ value: "a", label: "概览", content: <span className="text-meta text-ink-2">概览面板</span> }, { value: "b", label: "详情", content: null }]} />,
      <SimpleTabs variant="pill" size="sm" items={[{ value: "a", label: "日历", content: null }, { value: "b", label: "清单", content: null }]} />,
      <SimpleTabs variant="segmented" size="sm" items={[{ value: "a", label: "本地", content: null }, { value: "b", label: "共享", content: null }]} />,
      <Tabs defaultValue="a" size="sm"><TabsList><TabsTrigger value="a">可用</TabsTrigger><TabsTrigger value="b" disabled>已禁用</TabsTrigger></TabsList><TabsContent value="a" className="text-meta text-ink-3">仅可用项可聚焦</TabsContent></Tabs>,
      <SimpleTabs variant="underline" size="sm" items={[{ value: "a", label: "索引中…", badge: <Badge tone="accent">同步</Badge>, content: null }, { value: "b", label: "日志", content: null }]} />,
      <SimpleTabs variant="underline" size="sm" items={[{ value: "a", label: "冲突项", badge: <Badge tone="red">2</Badge>, content: <span className="text-meta text-red">发现 2 处版本分歧</span> }]} />,
      <SimpleTabs variant="underline" size="sm" items={[{ value: "a", label: "秋季独立摄影展主策展笔记", content: null }, { value: "b", label: "场馆排期", content: null }]} />,
      <SimpleTabs variant="segmented" size="sm" items={[{ value: "a", label: "全部", content: null }, { value: "b", label: "未读", content: null }, { value: "c", label: "已存", content: null }]} />,
    ]),
    buildCode: (p) => `import { SimpleTabs } from "@silan/ui/core";\n\n<SimpleTabs variant="${p.variant}" size="${p.size}" orientation="${p.orientation}" items={[{ value: "notes", label: "动态笔记", content: <div>…</div> }]} />`,
  }),

  defineStory({
    id: "accordion", name: "Accordion, AccordionItem, AccordionTrigger, AccordionContent", titleZh: "建筑发丝手风琴折叠组",
    category: "navigation", importPath: "@silan/ui/core", summary: "基于 Base UI Accordion，提供发丝分隔、瓷面边框与齐平三种容器，支持单开/多开及减弱动效零跳变。", keywords: ["accordion", "collapse", "disclosure", "手风琴", "折叠"],
    initialProps: { variant: "bordered" as "divided" | "bordered" | "flush", multiple: false, indicatorPosition: "right" as "right" | "left", disabled: false },
    controls: [sel("variant", "容器风格", [["divided", "发丝 divided"], ["bordered", "边框 bordered"], ["flush", "齐平 flush"]]), bool("multiple", "允许同时展开 multiple"), sel("indicatorPosition", "箭头位置", [["right", "右侧 right"], ["left", "左侧 left"]]), bool("disabled", "禁用整体 disabled")],
    api: [api("variant", '"divided" | "bordered" | "flush"', '"divided"', "发丝边框外观层级"), api("multiple", "boolean", "false", "是否允许多个条目同时展开"), api("indicatorPosition", '"right" | "left"', '"right"', "AccordionTrigger 旋转箭头位置"), api("subtitle / trailing", "ReactNode", "undefined", "触发行副标题与右侧徽章槽")],
    renderPreview: (p) => (
      <Accordion key={`${p.variant}-${p.multiple}`} variant={p.variant} multiple={p.multiple} disabled={p.disabled} defaultValue={["a"]}>
        <AccordionItem value="a"><AccordionTrigger indicatorPosition={p.indicatorPosition} leadingIcon={<Lock size={14} />} subtitle="本地 SQLite + 目录白名单" trailing={<Badge tone="green">已启用</Badge>}>一、个人数据主权与存储位置</AccordionTrigger><AccordionContent>所有动态笔记、长期记忆与对话记录默认存放在本机目录，可随时导出或彻底遗忘。</AccordionContent></AccordionItem>
        <AccordionItem value="b"><AccordionTrigger indicatorPosition={p.indicatorPosition} leadingIcon={<ShieldCheck size={14} />} subtitle="外发邮件与外部写入二次确认" trailing={<Badge tone="amber">门禁</Badge>}>二、确认门禁与可逆回执</AccordionTrigger><AccordionContent>涉及对外发送或修改受保护目录时，系统将停留在确认门禁并展示完整差异预览。</AccordionContent></AccordionItem>
        <AccordionItem value="c"><AccordionTrigger indicatorPosition={p.indicatorPosition} leadingIcon={<Info size={14} />}>三、离线本地运行模式</AccordionTrigger><AccordionContent>断网期间本地笔记阅读、搜索与草稿编辑均保持零中断。</AccordionContent></AccordionItem>
      </Accordion>
    ),
    renderMatrix: () => makeMatrix([
      <Accordion variant="divided" defaultValue={["1"]}><AccordionItem value="1"><AccordionTrigger>默认展开项</AccordionTrigger><AccordionContent>安静清晰的折叠正文。</AccordionContent></AccordionItem></Accordion>,
      <Accordion variant="bordered"><AccordionItem value="1"><AccordionTrigger subtitle="悬停高亮背景">边框模式标题</AccordionTrigger><AccordionContent>正文内容</AccordionContent></AccordionItem></Accordion>,
      <Accordion variant="bordered" className="ring-2 ring-ring-accent"><AccordionItem value="1"><AccordionTrigger>键盘聚焦项</AccordionTrigger><AccordionContent>支持上下键移动。</AccordionContent></AccordionItem></Accordion>,
      <Accordion variant="bordered" disabled><AccordionItem value="1"><AccordionTrigger>已锁定策略组</AccordionTrigger><AccordionContent>不可展开</AccordionContent></AccordionItem></Accordion>,
      <Accordion variant="divided" defaultValue={["1"]}><AccordionItem value="1"><AccordionTrigger trailing={<Badge tone="accent">同步中</Badge>}>正在拉取回执</AccordionTrigger><AccordionContent>刷新中…</AccordionContent></AccordionItem></Accordion>,
      <Accordion variant="bordered" className="border-line-danger" defaultValue={["1"]}><AccordionItem value="1"><AccordionTrigger trailing={<Badge tone="red">异常</Badge>}>目录授权已失效</AccordionTrigger><AccordionContent><span className="text-red">请重新授予本地读取权限。</span></AccordionContent></AccordionItem></Accordion>,
      <Accordion variant="flush" defaultValue={["1"]}><AccordionItem value="1"><AccordionTrigger subtitle="含场馆布展、灯光与导览手册完整条款">秋季独立书店巡展筹备与各方协作说明长标题</AccordionTrigger><AccordionContent>高密度中文文本依然保持 1.66 行高呼吸感。</AccordionContent></AccordionItem></Accordion>,
      <Accordion variant="bordered" defaultValue={["1"]}><AccordionItem value="1"><AccordionTrigger indicatorPosition="left">390px 左箭头</AccordionTrigger><AccordionContent>窄屏无溢出</AccordionContent></AccordionItem></Accordion>,
    ]),
    buildCode: (p) => `import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "@silan/ui/core";\n\n<Accordion variant="${p.variant}"${p.multiple ? " multiple" : ""}${p.disabled ? " disabled" : ""} defaultValue={["a"]}>\n  <AccordionItem value="a"><AccordionTrigger indicatorPosition="${p.indicatorPosition}">数据主权说明</AccordionTrigger><AccordionContent>默认保留在本机。</AccordionContent></AccordionItem>\n</Accordion>`,
  }),

  defineStory({
    id: "breadcrumb-toc", name: "Breadcrumb, Toc", titleZh: "面包屑路径与动态笔记目录大纲",
    category: "navigation", importPath: "@silan/ui/core", summary: "带截断保护与 aria-current 的空间层级面包屑，搭配勿忘我钴蓝弹簧游标的动态笔记目录大纲。", keywords: ["breadcrumb", "toc", "outline", "面包屑", "目录", "大纲"],
    initialProps: { showIcons: true, title: "文档大纲", showLevel3: true },
    controls: [bool("showIcons", "显示路径图标"), txt("title", "Toc 标题"), bool("showLevel3", "展示三级标题 H3")],
    api: [api("items (Breadcrumb)", "readonly BreadcrumbItem[]", "undefined", "路径段列表，末项自动标为 aria-current=page"), api("items (Toc)", "readonly TocHeadingItem[]", "required", "H1–H3 标题节点列表"), api("activeId / onSelect", "string | null / (id: string) => void", "null / undefined", "当前高亮章节及点击跳转回调")],
    renderPreview: (p, ctx) => <BreadcrumbTocDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <Breadcrumb items={[{ label: "工作区", onClick: () => undefined }, { label: "摄影空间", onClick: () => undefined }, { label: "布展笔记" }]} />,
      <Toc items={TOC_HEADINGS.slice(0, 3)} activeId="sec-intro" />,
      <Toc title="聚焦定位" items={TOC_HEADINGS.slice(0, 3)} activeId="sec-sync" />,
      <Breadcrumb items={[{ label: "只读归档", disabled: true }, { label: "2025 年终回顾" }]} />,
      <div className="flex items-center gap-2"><Breadcrumb items={[{ label: "同步目录" }, { label: "索引中…" }]} /><Badge tone="accent">更新</Badge></div>,
      <Breadcrumb items={[{ label: "工作区" }, { label: "已移除目录（路径失效）" }]} className="text-red" />,
      <Breadcrumb items={[{ label: "二零二六秋季独立书店巡展合作空间" }, { label: "场馆灯光与纸质画册印前终审核对清单.md" }]} />,
      <Toc title="窄屏大纲" items={TOC_HEADINGS.slice(0, 4)} activeId="sec-boundary" />,
    ]),
    buildCode: (p) => `import { Breadcrumb, Toc } from "@silan/ui/core";\n\n<Breadcrumb items={[{ label: "工作区", onClick: () => {} }, { label: "展览手册.md" }]} />\n<Toc title="${p.title}" items={headings} activeId="sec-sync" onSelect={(id) => {}} />`,
  }),

  defineStory({
    id: "context-glide", name: "ContextMenu, GlideMenu", titleZh: "右键上下文菜单与弹簧滑移列表",
    category: "navigation", importPath: "@silan/ui/core", summary: "Base UI 液态玻璃右键菜单（支持分组、快捷键与警示项）搭配 GPU 合成 GlideMenu 滑移高亮列表。", keywords: ["contextmenu", "glidemenu", "menu", "右键菜单", "滑移列表"],
    initialProps: { showShortcuts: true, disableDanger: false },
    controls: [bool("showShortcuts", "显示快捷键帽"), bool("disableDanger", "禁用警示项")],
    api: [api("items (ContextMenu)", "readonly ContextMenuEntry[]", "undefined", "声明式菜单条目（item / label / separator）"), api("tone / danger", '"default" | "danger" / boolean', '"default"', "警示操作自动切换砖红语义"), api("rowSelector (GlideMenu)", "string", '"[data-menu-row]"', "触发弹簧滑移高亮的列表行选择器")],
    renderPreview: (p, ctx) => <ContextGlideDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <GlideMenu className="rounded-row border border-line bg-surface p-1"><button data-menu-row type="button" className="relative z-10 w-full rounded-row px-2.5 py-1.5 text-left text-meta">常态菜单行</button></GlideMenu>,
      <div className="rounded-row border border-line bg-surface p-1"><div className="rounded-row bg-hover px-2.5 py-1.5 text-meta text-ink">悬停滑移高亮行</div></div>,
      <div className="rounded-row border border-line bg-surface p-1 ring-2 ring-ring-accent"><div className="rounded-row bg-accent-tint px-2.5 py-1.5 text-meta text-accent-ink">选中与聚焦行</div></div>,
      <div className="rounded-row border border-line bg-surface p-1 opacity-45"><div className="px-2.5 py-1.5 text-meta">只读禁用项</div></div>,
      <div className="flex items-center justify-between rounded-row border border-line bg-surface px-2.5 py-1.5 text-meta"><span>正在加载上下文动作…</span><Badge tone="accent">就绪</Badge></div>,
      <div className="rounded-row border border-line bg-surface p-1"><div className="rounded-row bg-red-tint px-2.5 py-1.5 text-meta text-red">彻底遗忘此条记录</div></div>,
      <GlideMenu className="rounded-row border border-line bg-surface p-1"><button data-menu-row type="button" className="relative z-10 w-full truncate rounded-row px-2.5 py-1.5 text-left text-meta">秋季独立摄影展筹备会议纪要与导览排期总览</button></GlideMenu>,
      <ContextMenu items={[{ label: "快速编辑" }, { label: "彻底遗忘", tone: "danger" }]}><div className="rounded-row border border-dashed border-line-strong bg-canvas px-3 py-2 text-center text-meta text-ink-3">390px 长按 / 右键区</div></ContextMenu>,
    ]),
    buildCode: (p) => `import { ContextMenu, GlideMenu } from "@silan/ui/core";\n\n<ContextMenu items={[{ label: "重命名"${p.showShortcuts ? ', shortcut: "mod+r"' : ""} }, { kind: "separator" }, { label: "彻底遗忘", tone: "danger"${p.disableDanger ? ", disabled: true" : ""} }]}><div>右键触发区域</div></ContextMenu>`,
  }),

  /* Group 4: data-entry (4) */
  defineStory({
    id: "inputs", name: "Input, TextArea, SearchBar", titleZh: "输入框、自增高文本域与搜索栏",
    category: "data-entry", importPath: "@silan/ui/core", summary: "统一 6px 瓷面输入原语：单行 Input、自动增高计数 TextArea 以及支持快捷键帽与 Esc 清空的 SearchBar。", keywords: ["input", "textarea", "searchbar", "输入", "文本域", "搜索栏"],
    initialProps: { tone: "field" as "field" | "surface", size: "md" as "sm" | "md", showCount: true, clearable: true, loading: false, error: false, disabled: false },
    controls: [sel("tone", "底色层次", [["field", "field 柔和"], ["surface", "surface 纯瓷"]]), sel("size", "尺寸规格", [["sm", "sm"], ["md", "md"]]), bool("showCount", "字数统计 showCount"), bool("clearable", "可一键清空 clearable"), bool("loading", "SearchBar 检索中"), bool("error", "校验异常 error"), bool("disabled", "禁用 disabled")],
    api: [api("tone", '"field" | "surface"', '"field"', "输入框语义底色"), api("autoResize / minRows / maxRows", "boolean / number / number", "true / 3 / 8", "TextArea 自动增高行数边界"), api("showCount / clearable", "boolean / boolean", "false / false", "TextArea 实时字数与清空按钮"), api("shortcut / loading", "string / boolean", "undefined / false", "SearchBar 空态快捷键帽与检索中旋转器")],
    renderPreview: (p, ctx) => <InputsSuiteDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <Input uiSize="sm" defaultValue="摄影工作室空间" aria-label="常态" />,
      <SearchBar value="" onChange={() => undefined} shortcut="mod+k" size="sm" placeholder="快速搜索…" />,
      <Input uiSize="sm" defaultValue="聚焦描边" className="border-line-strong ring-2 ring-ring-accent" aria-label="聚焦" />,
      <TextArea disabled defaultValue="只读归档备注" minRows={2} />,
      <SearchBar value="秋季展览" onChange={() => undefined} loading size="sm" />,
      <TextArea error showCount maxLength={20} defaultValue="超过字数限制的输入示例文本内容" minRows={2} />,
      <TextArea showCount clearable defaultValue="二零二六年秋季独立书店巡展合作条款、场馆布展排期及语音导览二维码布置说明。" minRows={2} />,
      <SearchBar value="导览" onChange={() => undefined} size="sm" />,
    ]),
    buildCode: (p) => `import { Input, TextArea, SearchBar } from "@silan/ui/core";\n\n<SearchBar value={q} onChange={setQ} shortcut="mod+k" size="${p.size}" tone="${p.tone}"${p.loading ? " loading" : ""} />\n<TextArea tone="${p.tone}"${p.showCount ? " showCount" : ""}${p.clearable ? " clearable" : ""}${p.error ? " error" : ""} maxLength={140} />`,
  }),

  defineStory({
    id: "selection-controls", name: "Checkbox, CheckboxGroup, RadioGroup, Switch, SegmentedControl", titleZh: "复选、单选、开关与分段控件",
    category: "data-entry", importPath: "@silan/ui/core", summary: "Base UI 无障碍多选/父级全选半选、卡片式单选组、触感开关与 Motion 弹簧分段选择器。", keywords: ["checkbox", "radio", "switch", "segmented", "复选", "单选", "开关"],
    initialProps: { radioVariant: "card" as "default" | "card", orientation: "vertical" as "vertical" | "horizontal", disabled: false },
    controls: [sel("radioVariant", "Radio 样式", [["default", "简洁行 default"], ["card", "瓷面卡片 card"]]), sel("orientation", "排列方向", [["vertical", "垂直"], ["horizontal", "水平"]]), bool("disabled", "禁用整体 disabled")],
    api: [api("parent / allValues", "boolean / readonly string[]", "undefined", "CheckboxGroup 联动父级全选与半选态"), api("variant (RadioGroup)", '"default" | "card"', '"default"', "轻量单选行或瓷面卡片选项"), api("checked / onChange (Switch)", "boolean / (next: boolean) => void", "required", "开关受控状态"), api("options / value (SegmentedControl)", "readonly T[] / T", "required", "弹簧滑块分段控件")],
    renderPreview: (p, ctx) => <SelectionControlsDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <div className="flex items-center gap-4"><Checkbox defaultChecked label="本地索引" /><Switch checked label="回执" onChange={() => undefined} /></div>,
      <RadioGroup defaultValue="a" variant="card" options={[{ value: "a", label: "外发前确认", description: "安全门禁默认项" }]} />,
      <Checkbox indeterminate label="部分空间已勾选（半选态）" />,
      <div className="flex items-center gap-4"><Checkbox disabled defaultChecked label="已锁定" /><Switch checked={false} disabled label="禁用开关" onChange={() => undefined} /></div>,
      <SegmentedControl options={["a", "b"] as const} value="a" labels={{ a: "同步中", b: "已完成" }} onChange={() => undefined} />,
      <Checkbox label={<span className="text-red">需要勾选至少一项授权范围</span>} />,
      <Checkbox defaultChecked label="自动将个人空间内的动态笔记大纲纳入本地离线语义检索索引" description="仅在当前设备生效，不上传第三方服务" />,
      <SegmentedControl options={["day", "week", "month"] as const} value="week" labels={{ day: "日", week: "周", month: "月" }} onChange={() => undefined} />,
    ]),
    buildCode: (p) => `import { Checkbox, CheckboxGroup, RadioGroup, Switch, SegmentedControl } from "@silan/ui/core";\n\n<RadioGroup variant="${p.radioVariant}" orientation="${p.orientation}"${p.disabled ? " disabled" : ""} options={[{ value: "ask", label: "外发前确认" }]} />`,
  }),

  defineStory({
    id: "select-combobox", name: "SelectField, Combobox", titleZh: "下拉选择与多选检索空间 Combobox",
    category: "data-entry", importPath: "@silan/ui/core", summary: "替代原生 select 的瓷面下拉选择器，以及支持实时过滤与可移除 Chips 的单选/多选 Combobox。", keywords: ["select", "combobox", "chips", "multiselect", "下拉", "多选"],
    initialProps: { size: "md" as "sm" | "md", tone: "field" as "field" | "surface", clearable: true, disabled: false },
    controls: [sel("size", "控件尺寸", [["sm", "sm"], ["md", "md"]]), sel("tone", "表面底色", [["field", "field"], ["surface", "surface"]]), bool("clearable", "允许一键清空"), bool("disabled", "禁用 disabled")],
    api: [api("options", "readonly ComboboxOption[]", "required", "含 label / description / badge / disabled"), api("multiple", "boolean", "false", "开启多选并在输入框内渲染可移除 Chips"), api("clearable", "boolean", "false", "显示清空已选项按钮"), api("tone / size", '"field"|"surface" / "sm"|"md"', '"field" / "md"', "统一样式与触控高度")],
    renderPreview: (p, ctx) => <SelectComboboxDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <SelectField ariaLabel="常态" size="sm" value="studio" options={SPACE_OPTIONS.slice(0, 3)} />,
      <Combobox options={SPACE_OPTIONS} defaultValue="podcast" size="sm" placeholder="搜索空间…" />,
      <Combobox multiple options={SPACE_OPTIONS} defaultValue={["studio", "reading"]} size="sm" className="ring-2 ring-ring-accent" />,
      <Combobox options={SPACE_OPTIONS} defaultValue="studio" disabled size="sm" />,
      <SelectField ariaLabel="同步中" size="sm" value="studio" options={[{ value: "studio", label: "正在刷新空间目录…" }]} />,
      <Combobox options={[]} emptyText="未找到匹配空间，请调整检索词" size="sm" className="border-line-danger" />,
      <Combobox multiple options={[{ value: "long", label: "二零二六秋季独立摄影展与画册策展空间" }]} defaultValue={["long"]} size="sm" />,
      <Combobox multiple options={SPACE_OPTIONS} defaultValue={["studio", "podcast"]} size="sm" clearable />,
    ]),
    buildCode: (p) => `import { SelectField, Combobox } from "@silan/ui/core";\n\n<Combobox multiple options={spaces} value={mounted} onValueChange={setMounted} size="${p.size}" tone="${p.tone}"${p.clearable ? " clearable" : ""}${p.disabled ? " disabled" : ""} />`,
  }),

  defineStory({
    id: "slider-hotkey", name: "Slider, HotkeyInput", titleZh: "连续滑块与交互式快捷键录制",
    category: "data-entry", importPath: "@silan/ui/core", summary: "支持单值与 [min, max] 双端区间的 Base UI 滑块，以及跨平台捕获组合键的实时 HotkeyInput 录制器。", keywords: ["slider", "range", "hotkeyinput", "shortcut", "滑块", "快捷键录制"],
    initialProps: { rangeMode: false, showValue: true, step: 5, disabled: false },
    controls: [bool("rangeMode", "双端区间模式"), bool("showValue", "显示实时读数"), rng("step", "步进 step", 1, 20, 1), bool("disabled", "禁用 disabled")],
    api: [api("value / defaultValue", "number | readonly [number, number]", "undefined", "传入数组自动渲染双端区间滑块"), api("formatValue", "(v: number) => string", "undefined", "自定义 tabular-nums 读数格式"), api("value / onChange (HotkeyInput)", "readonly string[] / (keys: string[]) => void", "required", "组合键数组，支持 Esc 取消与 Backspace 清除")],
    renderPreview: (p, ctx) => <SliderHotkeyDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <Slider defaultValue={60} label="默认滑块" showValue />,
      <HotkeyInput value={["Meta", "K"]} onChange={() => undefined} />,
      <Slider defaultValue={[25, 75]} label="区间滑块" showValue formatValue={(v) => `${v}%`} />,
      <div className="space-y-2"><Slider defaultValue={40} disabled label="禁用滑块" /><HotkeyInput value={["Alt", "Space"]} disabled onChange={() => undefined} /></div>,
      <Slider defaultValue={82} label="索引进度阈值" showValue formatValue={(v) => `${v} 篇`} />,
      <HotkeyInput value={[]} placeholder="未绑定快捷键（点击录制）" onChange={() => undefined} className="border-line-danger" />,
      <Slider defaultValue={50} label="单次外部动作最大允许读取本地文件数量上限" showValue formatValue={(v) => `${v} 份`} />,
      <HotkeyInput value={["Meta", "Shift", "P"]} onChange={() => undefined} />,
    ]),
    buildCode: (p) => `import { Slider, HotkeyInput } from "@silan/ui/core";\n\n<Slider defaultValue={${p.rangeMode ? "[20, 75]" : "64"}} step={${p.step}}${p.showValue ? " showValue" : ""}${p.disabled ? " disabled" : ""} label="召回阈值" />\n<HotkeyInput value={keys} onChange={setKeys} />`,
  }),

  /* Group 5: data-display (4) */
  defineStory({
    id: "avatar-file", name: "Avatar, AvatarGroup, FileTypeIcon", titleZh: "头像叠组与语义文件图标",
    category: "data-display", importPath: "@silan/ui/core", summary: "支持中英文单字/双字回退的瓷面头像叠组，以及按扩展名自动解析 Phosphor 1.5px / 钴蓝双色的文件图标。", keywords: ["avatar", "avatargroup", "file", "icon", "头像", "文件图标"],
    initialProps: { size: "md" as AvatarSize, tone: "neutral" as AvatarTone, max: 3, activeIcon: false },
    controls: [sel("size", "头像尺寸", [["xs", "xs"], ["sm", "sm"], ["md", "md"], ["lg", "lg"]]), sel("tone", "单头像色调", [["neutral", "中性瓷面"], ["accent", "勿忘我钴蓝"]]), rng("max", "叠组上限 max", 2, 5, 1), bool("activeIcon", "文件图标激活态")],
    api: [api("name / src / fallback", "string / string / ReactNode", "undefined", "Avatar 自动推导中文首字或英文首字母"), api("items / max", "readonly AvatarProps[] / number", "undefined", "AvatarGroup 溢出自动渲染 +N 计数"), api("name / kind", "string / FileKind", "undefined", "FileTypeIcon 按文件名自动识别 12 种语义类型")],
    renderPreview: (p) => (
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-line bg-surface p-4">
          <div className="flex items-center gap-3"><Avatar name="林溪" size={p.size} tone={p.tone} /><Avatar name="Alan Wu" size={p.size} tone="accent" /><Avatar name="白芷" size={p.size} /></div>
          <AvatarGroup items={AVATAR_PEOPLE} max={p.max} size={p.size} />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {SAMPLE_FILES.map((file) => <div key={file} className="flex items-center gap-2 rounded-row border border-line-soft bg-canvas px-2.5 py-2"><FileTypeIcon name={file} size={17} active={p.activeIcon} /><span className="min-w-0 truncate text-meta text-ink-2">{file}</span></div>)}
        </div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <div className="flex items-center gap-2"><Avatar name="林溪" tone="accent" /><FileTypeIcon name="notes.md" size={18} /></div>,
      <AvatarGroup items={AVATAR_PEOPLE} max={3} size="sm" />,
      <div className="flex items-center gap-2"><Avatar name="陈墨" className="ring-2 ring-ring-accent" /><FileTypeIcon name="policy.ts" size={18} active /></div>,
      <div className="flex items-center gap-2 opacity-45"><Avatar name="访客" /><FileTypeIcon kind="archive" size={18} /></div>,
      <div className="flex items-center gap-2"><Avatar name="同步" tone="accent" /><span className="text-meta text-ink-3">加载协作者列表…</span></div>,
      <div className="flex items-center gap-2"><FileTypeIcon name="broken.pdf" size={18} /><span className="text-meta text-red">PDF 损坏无法解析</span></div>,
      <div className="flex items-center gap-2"><FileTypeIcon name="秋季独立书店巡展合作条款与场馆排期.md" size={18} active /><span className="truncate text-meta">秋季独立书店巡展合作条款与场馆排期.md</span></div>,
      <div className="flex items-center justify-between"><AvatarGroup items={AVATAR_PEOPLE} max={3} size="xs" /><div className="flex gap-1.5"><FileTypeIcon name="a.md" /><FileTypeIcon name="b.csv" /><FileTypeIcon name="c.pdf" /></div></div>,
    ]),
    buildCode: (p) => `import { Avatar, AvatarGroup, FileTypeIcon } from "@silan/ui/core";\n\n<Avatar name="林溪" size="${p.size}" tone="${p.tone}" />\n<AvatarGroup items={members} max={${p.max}} size="${p.size}" />\n<FileTypeIcon name="展览动线.md"${p.activeIcon ? " active" : ""} />`,
  }),

  defineStory({
    id: "descriptions-qr", name: "Descriptions, QrCodeSvg", titleZh: "键值描述表与局域网配对二维码",
    category: "data-display", importPath: "@silan/ui/core", summary: "扁平网格审计元数据表 Descriptions，与零外联单 Path SVG 局域网配对二维码 QrCodeSvg。", keywords: ["descriptions", "qrcode", "qr", "metadata", "属性表", "二维码"],
    initialProps: { columns: "2" as "1" | "2" | "3", bordered: true, compact: false, qrSize: 132, qrValue: "silan://pair?host=studio.local&epoch=42" },
    controls: [sel("columns", "描述表列数", [["1", "1 列"], ["2", "2 列"], ["3", "3 列"]]), bool("bordered", "外框 bordered"), bool("compact", "紧凑 compact"), rng("qrSize", "二维码尺寸", 96, 180, 8, "px"), txt("qrValue", "配对载荷 payload")],
    api: [api("columns / bordered / compact", "1 | 2 | 3 / boolean / boolean", "2 / true / false", "Descriptions 网格布局与紧凑度"), api("items", "readonly DescriptionItem[]", "required", "键值对列表，支持 mono 标记"), api("value / size", "string / number", "required / 148", "QrCodeSvg 纯前端编码载荷与像素尺寸")],
    renderPreview: (p) => (
      <div className="flex flex-col gap-3.5">
        <Descriptions columns={Number(p.columns) as 1 | 2 | 3} bordered={p.bordered} compact={p.compact} items={[{ label: "宿主节点", value: "studio.local:4731", mono: true }, { label: "主题模式", value: "瓷白 #FFFFFF / 曜石黑 #0E0E0F" }, { label: "加密协议", value: "LAN Noise-IK · 零第三方中转", mono: true }, { label: "授权状态", value: <Badge tone="green" pill>已验证本机</Badge> }]} />
        <div className="flex flex-wrap items-center gap-4 rounded-card border border-line bg-surface p-3.5">
          <QrCodeSvg value={p.qrValue} size={p.qrSize} label="设备配对二维码" />
          <div className="min-w-0 flex-1 space-y-2"><Badge tone="accent" pill>ECC-M · 4 格静区</Badge><p className="text-meta leading-prose text-ink-2">纯前端 uqr 矩阵渲染，绝不向外部服务发送设备令牌。</p><Snippet code={p.qrValue || "(空值占位)"} /></div>
        </div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <QrCodeSvg value="silan://pair?node=desk-01" size={88} />,
      <Descriptions compact columns={2} items={[{ label: "空间", value: "摄影工作室" }, { label: "版本", value: "v0.5", mono: true }]} />,
      <QrCodeSvg value="silan://pair?focus=1" size={88} className="ring-2 ring-ring-accent" />,
      <div className="opacity-45"><QrCodeSvg value="silan://pair?expired=1" size={88} /></div>,
      <div className="flex items-center gap-3"><QrCodeSvg value="" size={84} /><Badge tone="accent">生成配对码…</Badge></div>,
      <div className="flex items-center gap-3"><QrCodeSvg value="" size={84} className="border-line-danger" /><span className="text-meta text-red">令牌已过期</span></div>,
      <Descriptions compact columns={1} items={[{ label: "挂载路径", value: "/Users/linxi/Documents/秋季独立摄影展筹备与画册归档", mono: true }]} />,
      <div className="flex items-center gap-3"><QrCodeSvg value="silan://pair?mobile=390" size={84} /><span className="text-meta text-ink-2">手机扫码配对</span></div>,
    ]),
    buildCode: (p) => `import { Descriptions, QrCodeSvg } from "@silan/ui/core";\n\n<Descriptions columns={${p.columns}} bordered={${p.bordered}} compact={${p.compact}} items={[{ label: "节点", value: "studio.local", mono: true }]} />\n<QrCodeSvg value="${p.qrValue}" size={${p.qrSize}} />`,
  }),

  defineStory({
    id: "code-diff", name: "CodeDiff, DiffStat", titleZh: "语义差异对照与变更比例条",
    category: "data-display", importPath: "@silan/ui/core", summary: "单栏/双栏实时切换的瓷面代码与文本差异视图，搭配 IBM Plex Mono 400 +N/-M 比例块指示器。", keywords: ["diff", "codediff", "diffstat", "差异", "对比"],
    initialProps: { mode: "unified" as "unified" | "split", blocks: 5, showNumbers: true, showEmpty: false },
    controls: [sel("mode", "对照模式", [["unified", "单栏 unified"], ["split", "双栏 split"]]), rng("blocks", "比例块数量", 3, 10, 1), bool("showNumbers", "显示 +N/-M 数字"), bool("showEmpty", "空差异态")],
    api: [api("before / after / unifiedDiff", "string", "undefined", "原始/修订文本或标准 unified diff"), api("mode", '"unified" | "split"', '"unified"', "单栏或双栏并排对照"), api("added / removed (DiffStat)", "number / number", "required", "新增与删除行数统计"), api("blocks / showNumbers", "number / boolean", "5 / true", "比例块格数与数字显隐")],
    renderPreview: (p) => (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-row border border-line bg-surface px-3 py-2"><span className="font-mono text-meta text-ink">space-policy.ts</span><DiffStat added={p.showEmpty ? 0 : 4} removed={p.showEmpty ? 0 : 2} blocks={p.blocks} showNumbers={p.showNumbers} /></div>
        <CodeDiff title="space-policy.ts" mode={p.mode} before={p.showEmpty ? undefined : SAMPLE_BEFORE} after={p.showEmpty ? undefined : SAMPLE_AFTER} />
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <div className="flex items-center justify-between"><span className="font-mono text-meta">policy.ts</span><DiffStat added={12} removed={4} /></div>,
      <CodeDiff title="split.ts" mode="split" before="limit: 2" after="limit: 4" maxHeightClass="max-h-28" />,
      <CodeDiff title="focus.ts" before="v1" after="v2" maxHeightClass="max-h-28" className="ring-2 ring-ring-accent" />,
      <CodeDiff title="unchanged.md" maxHeightClass="max-h-24" />,
      <CodeDiff title="patch.ts" unifiedDiff={"@@ -1,2 +1,3 @@\n const ok = true;\n+const syncing = true;"} maxHeightClass="max-h-28" />,
      <CodeDiff title="conflict.md" unifiedDiff={"@@ -1,2 +1,2 @@\n-远端：周四开馆\n+本地：周五预展"} maxHeightClass="max-h-28" className="border-line-danger" />,
      <CodeDiff title="秋季展览动线说明.md" before="东侧摆放三组木质展台。" after="东侧改用两组石材展台并增设无障碍语音导览牌。" maxHeightClass="max-h-32" />,
      <div className="flex items-center justify-between"><span className="truncate font-mono text-micro">exhibition.md</span><DiffStat added={28} removed={9} blocks={5} /></div>,
    ]),
    buildCode: (p) => `import { CodeDiff, DiffStat } from "@silan/ui/core";\n\n<DiffStat added={4} removed={2} blocks={${p.blocks}}${p.showNumbers ? "" : " showNumbers={false}"} />\n<CodeDiff title="space-policy.ts" mode="${p.mode}" before={before} after={after} />`,
  }),

  defineStory({
    id: "timing-number", name: "ElapsedTime, AnimatedNumber", titleZh: "流式耗时计时与物理弹簧数字",
    category: "data-display", importPath: "@silan/ui/core", summary: "仅在 running=true 时按需跳动的等宽耗时器，与基于 Motion 物理弹簧平滑过渡的数字读数。", keywords: ["elapsed", "timer", "animatednumber", "spring", "计时", "数字"],
    initialProps: { running: true, prefix: "耗时", stepDelta: 64 },
    controls: [bool("running", "保持计时 running"), txt("prefix", "计时前缀"), rng("stepDelta", "步进增量", 10, 200, 10)],
    api: [api("running / startedAtMs", "boolean / number", "false / undefined", "开启实时刷新与计时起点"), api("elapsedMs / prefix", "number / string", "undefined", "固定耗时读数与前缀文案"), api("value / format", "number / (n: number) => string", "required / toLocaleString", "AnimatedNumber 目标数值与格式化函数")],
    renderPreview: (p) => <TimingNumberDemo {...p} />,
    renderMatrix: () => makeMatrix([
      <div className="flex items-center gap-4"><ElapsedTime elapsedMs={3240} prefix="耗时" /><span className="font-mono text-ui"><AnimatedNumber value={420} /></span></div>,
      <div className="inline-flex rounded-row bg-hover px-2.5 py-1"><ElapsedTime elapsedMs={12800} prefix="悬停预览" /></div>,
      <div className="inline-flex rounded-row px-2.5 py-1 ring-2 ring-ring-accent"><ElapsedTime elapsedMs={65200} prefix="选中指标" /></div>,
      <div className="flex items-center gap-3 opacity-50"><ElapsedTime running={false} elapsedMs={0} prefix="已停止" /><AnimatedNumber value={0} className="font-mono text-meta" /></div>,
      <div className="flex items-center gap-2"><span className="size-1.5 animate-pulse rounded-full bg-accent" /><ElapsedTime running startedAtMs={Date.now() - 4100} prefix="流式执行" /></div>,
      <div className="flex items-center gap-2"><ElapsedTime elapsedMs={90500} prefix="超时中断" className="text-red" /><Badge tone="red">90s 上限</Badge></div>,
      <div className="flex flex-wrap items-center gap-3"><ElapsedTime elapsedMs={184200} prefix="本轮本地检索与摘要累计耗时" /><AnimatedNumber value={128490} format={(n) => `共检索 ${Math.round(n).toLocaleString()} 条片段`} className="text-meta text-ink-2" /></div>,
      <div className="flex items-center justify-between"><ElapsedTime running startedAtMs={Date.now() - 8200} prefix="计时" /><AnimatedNumber value={98} format={(n) => `${Math.round(n)}%`} className="font-mono text-ui" /></div>,
    ]),
    buildCode: (p) => `import { ElapsedTime, AnimatedNumber } from "@silan/ui/core";\n\n<ElapsedTime running={${p.running}} prefix="${p.prefix}" />\n<AnimatedNumber value={1280} format={(n) => \`\${Math.round(n)} 字\`} />`,
  }),

  /* Group 6: feedback (3) */
  defineStory({
    id: "alert-progress", name: "Alert, Progress, Skeleton", titleZh: "语义横幅、进度条与瓷面骨架屏",
    category: "feedback", importPath: "@silan/ui/core", summary: "带左侧微导轨的克制轻横幅、确定/不确定态 Base UI 进度条，以及低对比护眼瓷面骨架屏。", keywords: ["alert", "progress", "skeleton", "横幅", "进度条", "骨架屏"],
    initialProps: { tone: "accent" as AlertTone, progress: 68, indeterminate: false, compact: false, dismissible: true },
    controls: [sel("tone", "Alert 语义", [["info", "info 中性"], ["accent", "accent 钴蓝"], ["green", "green 通过"], ["amber", "amber 提示"], ["danger", "danger 警示"]]), rng("progress", "进度百分比", 0, 100, 5, "%"), bool("indeterminate", "不确定态 value={null}"), bool("compact", "紧凑模式 compact"), bool("dismissible", "允许关闭 dismissible")],
    api: [api("tone (Alert)", '"info" | "accent" | "amber" | "danger" | "green"', '"info"', "左侧导轨与淡底语义色"), api("value (Progress)", "number | null", "required", "传入 null 自动进入不确定加载态"), api("variant / lines (Skeleton)", '"text" | "block" | "circle" / number', '"block" / 1', "低对比瓷面占位形态")],
    renderPreview: (p, ctx) => <AlertProgressDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <Alert tone="info" compact title="本地目录已就绪" description="共监听 18 份动态笔记。" />,
      <Alert tone="accent" compact title="勿忘我钴蓝提醒" action={<Button size="xs" variant="quiet">查看</Button>} />,
      <Progress value={72} label="索引进度" showValue />,
      <Skeleton variant="text" lines={2} />,
      <Progress value={null} label="正在建立语义向量…" showValue />,
      <Alert tone="danger" compact title="检测到敏感凭据" description="外发前已自动阻断并掩码。" />,
      <Alert tone="amber" compact title="当前操作将同步修改秋季独立书店巡展空间下的四份共享文档，请先核对差异回执" />,
      <div className="space-y-2"><Progress value={45} size="xs" /><Skeleton variant="block" height={24} /></div>,
    ]),
    buildCode: (p) => `import { Alert, Progress, Skeleton } from "@silan/ui/core";\n\n<Alert tone="${p.tone}"${p.compact ? " compact" : ""}${p.dismissible ? " dismissible" : ""} title="本地索引就绪" />\n<Progress value={${p.indeterminate ? "null" : p.progress}} label="语义同步" showValue />\n<Skeleton variant="text" lines={2} />`,
  }),

  defineStory({
    id: "overlays-popover", name: "OverlayModal, OverlaySheet, Popover, Tooltip", titleZh: "模态弹窗、侧边抽屉与气泡浮层",
    category: "feedback", importPath: "@silan/ui/core", summary: "统一基于 Base UI 与 .mat-glass-chrome 的四大浮层原语，确保焦平面锁定、嵌套 Esc 与手势流畅关闭。", keywords: ["modal", "sheet", "drawer", "popover", "tooltip", "浮层", "弹窗", "抽屉"],
    initialProps: { sheetSide: "right" as "left" | "right", modalAlign: "center" as "center" | "top", popoverSide: "bottom" as "bottom" | "top" | "left" | "right" },
    controls: [sel("sheetSide", "抽屉方向", [["left", "左侧 left"], ["right", "右侧 right"]]), sel("modalAlign", "弹窗对齐", [["center", "居中 center"], ["top", "顶对齐 top"]]), sel("popoverSide", "气泡方向", [["bottom", "下方"], ["top", "上方"], ["left", "左侧"], ["right", "右侧"]])],
    api: [api("open / onClose", "boolean / () => void", "required", "OverlayModal 与 OverlaySheet 受控开关"), api("side (OverlaySheet)", '"left" | "right"', '"right"', "滑出与手势关闭方向"), api("side / align (PopoverContent)", '"top"|"bottom"|"left"|"right" / "start"|"center"|"end"', '"bottom" / "center"', "自动防碰撞定位"), api("content (Tooltip)", "ReactNode", "required", "替代原生 title 的液态玻璃轻提示")],
    renderPreview: (p, ctx) => <OverlaysPopoverDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <Tooltip content="液态玻璃轻提示"><Button size="xs" variant="secondary">悬停 Tooltip</Button></Tooltip>,
      <Popover><PopoverTrigger render={<Button size="xs" variant="secondary">点击 Popover</Button>} /><PopoverContent className="w-48"><PopoverTitle>快捷说明</PopoverTitle><PopoverDescription>点击外部即可关闭。</PopoverDescription></PopoverContent></Popover>,
      <div className="mat-glass-chrome rounded-popover p-2.5 text-meta ring-2 ring-ring-accent">聚焦浮层表面</div>,
      <Tooltip content="已禁用" disabled><Button size="xs" variant="secondary" disabled>禁用触发</Button></Tooltip>,
      <div className="mat-glass-chrome flex items-center gap-2 rounded-popover p-2.5 text-meta"><Badge tone="accent">加载中</Badge><span>同步抽屉内容…</span></div>,
      <div className="mat-glass-chrome rounded-popover border border-line-danger p-2.5 text-meta text-red">确认前无法关闭警示浮层</div>,
      <div className="mat-glass-chrome rounded-popover p-2.5 text-meta text-ink-2">所有浮层统一复用 .mat-glass-chrome，在降低透明度模式下自动退回纯瓷面。</div>,
      <div className="flex items-center justify-between gap-2"><Badge tone="accent">390px</Badge><span className="text-meta text-ink-3">单手边缘滑动关闭抽屉</span></div>,
    ]),
    buildCode: (p) => `import { OverlayModal, OverlaySheet, Popover, PopoverTrigger, PopoverContent, Tooltip } from "@silan/ui/core";\n\n<OverlayModal open={open} align="${p.modalAlign}" label="确认弹窗" onClose={close}>…</OverlayModal>\n<OverlaySheet open={sheet} side="${p.sheetSide}" label="详情抽屉" onClose={closeSheet}>…</OverlaySheet>`,
  }),

  defineStory({
    id: "empty-states", name: "Empty, EmptyStateIllustration", titleZh: "品牌微插画与诚实空态",
    category: "feedback", importPath: "@silan/ui/brand", summary: "5 组纯 JSX 建筑线描 + 勿忘我钴蓝点睛微插画，诚实表达欢迎、无结果、确认门禁、彻底遗忘与离线运行。", keywords: ["empty", "illustration", "forgotten", "offline", "空态", "插画"],
    initialProps: { kind: "welcome" as EmptyStateKind, compact: false, showAction: true, title: "新的空间，从随手记下第一句开始" },
    controls: [sel("kind", "插画语义 kind", [["welcome", "welcome · 新空间"], ["no-results", "no-results · 暂无匹配"], ["approval-gate", "approval-gate · 确认门禁"], ["forgotten", "forgotten · 已彻底遗忘"], ["offline-relay", "offline-relay · 离线本地"]]), bool("compact", "紧凑模式 compact"), bool("showAction", "展示主动作按钮"), txt("title", "主标题 title")],
    api: [api("kind", '"welcome" | "no-results" | "approval-gate" | "forgotten" | "offline-relay"', '"welcome"', "五组规范品牌空态语义"), api("compact", "boolean", "false", "缩小插画与留白以适配抽屉或弹窗"), api("action", "ReactNode", "undefined", "底部主动作按钮槽位")],
    renderPreview: (p, ctx) => (
      <div className="flex flex-col gap-3.5">
        <div className="rounded-card border border-line bg-surface"><Empty kind={p.kind} compact={p.compact} title={p.title} description="所有本地文档与长期记忆均保留在你的设备上，支持随时审阅或彻底遗忘。" action={p.showAction ? <Button variant="primary" size="sm" onClick={() => ctx.notify(`触发空态动作：${p.kind}`)}><Plus size={13} /><span>开始第一步</span></Button> : undefined} /></div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">{EMPTY_STATE_KINDS.map((k) => <div key={k} className="flex flex-col items-center gap-1 rounded-row border border-line-soft bg-canvas p-2"><EmptyStateIllustration kind={k} compact /><span className="font-mono text-micro text-ink-4">{k}</span></div>)}</div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <Empty kind="welcome" compact title="新的个人空间" description="创建第一篇动态笔记或直接开始对话。" />,
      <Empty kind="no-results" compact title="未找到匹配内容" action={<Button size="xs" variant="secondary">清除筛选</Button>} />,
      <Empty kind="approval-gate" compact title="等待你的确认授权" description="外发前系统始终停在此门禁。" />,
      <Empty kind="forgotten" compact title="已彻底遗忘" description="原文、摘要与向量索引均已清除。" />,
      <Empty kind="offline-relay" compact title="正在重连本地宿主…" description="离线期间本地浏览不受影响。" />,
      <Empty kind="offline-relay" compact title="连接中断 · 本地只读" action={<Button size="xs" variant="danger">立即重试</Button>} />,
      <Empty kind="forgotten" compact title="你请求的隐私记忆片段及其派生摘要已完成彻底遗忘并留存审计回执" description="该操作不可撤销，后续对话与检索不再出现相关记录。" />,
      <Empty kind="approval-gate" compact title="待确认外发" action={<Button size="xs" variant="primary">查看详情</Button>} />,
    ]),
    buildCode: (p) => `import { Empty } from "@silan/ui/brand";\n\n<Empty kind="${p.kind}" compact={${p.compact}} title="${p.title}"${p.showAction ? ` action={<Button variant="primary" size="sm">开始第一步</Button>}` : ""} />`,
  }),
];
