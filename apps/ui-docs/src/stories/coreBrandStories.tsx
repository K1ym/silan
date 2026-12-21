import { useState, type ReactNode } from "react";
import {
  ActionIcon, ActionIconGroup, AnimatedNumber, Badge, Button, CodeDiff, CopyButton,
  Descriptions, EditableText, ElapsedTime, GlideMenu, Hotkey, IconButton, Input,
  OverlayModal, OverlaySheet, QrCodeSvg, ScrollShadow, SegmentedControl, SelectField,
  Snippet, Switch, TokenTag, Tooltip, type SilanTone,
} from "@silan/ui/core";
import {
  AgentTotem, EMPTY_STATE_KINDS, Empty, EmptyStateIllustration, SILAN_UI_ICON_IDS,
  SilanLogo, SilanUiIcon, TOTEM_EYES, TOTEM_GAZES, TOTEM_GLAZES, TOTEM_SHAPES,
  resolveTotemSpec, type EmptyStateKind, type SilanLogoVariant, type SilanMotionState,
  type SilanUiIconId, type TotemGazeId, type TotemGlazeId, type TotemShapeId, type TotemState,
} from "@silan/ui/brand";
import { Block, type SurfaceVariant } from "@silan/ui/workspace";
import {
  ArrowClockwise, Check, Copy, Folder, GearSix, NotePencil, PencilSimple, Play, Plus, Stop, WarningCircle, X,
} from "@silan/ui/icons";
import type { ComponentStoryEntry, MatrixCell, PropApiRow, StoryControlSpec } from "../lib/studioTypes";

function defineStory<P extends Record<string, unknown>>(story: ComponentStoryEntry<P>): ComponentStoryEntry {
  return story as unknown as ComponentStoryEntry;
}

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
const api = (name: string, type: string, defaultValue: string, description: string): PropApiRow => ({
  name, type, defaultValue, description,
});

const ALL_TONES: readonly SilanTone[] = ["neutral", "accent", "green", "amber", "red"];
const TONE_LABELS: Record<SilanTone, string> = {
  neutral: "中性灰", accent: "勿忘我钴蓝", green: "正常通过", amber: "待确认提示", red: "警示边界",
};
const ICON_ZH: Record<SilanUiIconId, string> = {
  memory: "长期记忆", "dynamic-note": "动态笔记", canvas: "协作画布", approval: "确认门禁",
  commitment: "跟进承诺", agent: "协作者", space: "工作空间", privacy: "隐私边界",
  forget: "彻底遗忘", citation: "记忆引用", deliberate: "结构裁决", playbook: "可复用流程",
  "margin-note": "纸边边注", devices: "多端设备", "quick-summon": "快速唤起",
  "model-routing": "通道调度", "secret-vault": "密钥保管库", federation: "安全联邦",
};
const SAMPLE_BEFORE = `export const spacePolicy = {\n  maxFilesPerAction: 2,\n  requireApprovalOnExternal: true,\n  retainDraftOnConflict: false,\n  noteSyncMode: "manual",\n};`;
const SAMPLE_AFTER = `export const spacePolicy = {\n  maxFilesPerAction: 4,\n  requireApprovalOnExternal: true,\n  retainDraftOnConflict: true,\n  noteSyncMode: "quiet-receipt",\n  allowAtomicUndo: true,\n};`;
const TOTEM_GALLERY: readonly { seed: string; name: string; shape: TotemShapeId; glaze: TotemGlazeId }[] = [
  { seed: "archivist-lin", name: "档案策展", shape: "pebble", glaze: "glacier" },
  { seed: "skeptic-mo", name: "逻辑审校", shape: "pillow", glaze: "obsidian" },
  { seed: "writer-qing", name: "长文润色", shape: "arch", glaze: "celadon" },
  { seed: "planner-he", name: "行程统筹", shape: "capsule", glaze: "limestone" },
  { seed: "curator-wu", name: "书目摘录", shape: "bell", glaze: "mist" },
  { seed: "studio-bai", name: "视觉布展", shape: "cloud", glaze: "bone" },
  { seed: "audio-lan", name: "播客剪辑", shape: "drop", glaze: "slate" },
  { seed: "keeper-tao", name: "账目核对", shape: "crest", glaze: "clay" },
];
const INITIAL_TAGS: readonly { id: string; text: string; tone: SilanTone; mono?: boolean }[] = [
  { id: "t1", text: "本地优先", tone: "accent" },
  { id: "t2", text: "v0.4.2-porcelain", tone: "neutral", mono: true },
  { id: "t3", text: "已验证可逆", tone: "green" },
  { id: "t4", text: "待确认边界", tone: "amber" },
];

function BadgeTagDemo({ tone, pill, mono, removable, label, notify }: { tone: SilanTone; pill: boolean; mono: boolean; removable: boolean; label: string; notify: (m: string) => void }) {
  const [tags, setTags] = useState([...INITIAL_TAGS]);
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={tone} pill={pill} mono={mono}>{label || "当前徽章"}</Badge>
        {ALL_TONES.map((t) => <Badge key={t} tone={t} pill={pill} mono={mono}>{TONE_LABELS[t]}</Badge>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {tags.map((it) => (
          <TokenTag
            key={it.id} tone={it.tone} mono={mono || it.mono} leadingIcon={<Folder size={11.5} />}
            onRemove={removable ? () => { setTags((c) => c.filter((x) => x.id !== it.id)); notify(`已移除标签「${it.text}」`); } : undefined}
          >
            {it.text}
          </TokenTag>
        ))}
        {tags.length < INITIAL_TAGS.length && <Button size="xs" variant="quiet" onClick={() => setTags([...INITIAL_TAGS])}>恢复标签</Button>}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-meta text-ink-3">
        <span className="inline-flex items-center gap-1.5"><span>全局检索</span><Hotkey keys="mod+k" /></span>
        <span className="inline-flex items-center gap-1.5"><span>切换工作台</span><Hotkey keys={["mod", "shift", "p"]} /></span>
        <span className="inline-flex items-center gap-1.5"><span>收起浮层</span><Hotkey keys="esc" size="xs" /></span>
      </div>
    </div>
  );
}

function InputsDemo({ uiSize, tone, mono, disabled, placeholder, notify }: { uiSize: "xs" | "sm" | "md"; tone: "field" | "surface" | "canvas" | "page"; mono: boolean; disabled: boolean; placeholder: string; notify: (m: string) => void }) {
  const [text, setText] = useState("秋季展览空间 · 动态笔记索引");
  const [editable, setEditable] = useState("点击即可原位编辑标题");
  const [enabled, setEnabled] = useState(true);
  const [viewMode, setViewMode] = useState<"day" | "week" | "month">("week");
  const [spaceVal, setSpaceVal] = useState("space-studio");
  return (
    <div className="flex w-full max-w-xl flex-col gap-3.5">
      <div className="flex flex-col gap-1">
        <label className="text-micro text-ink-3">单行文本输入（Input）</label>
        <Input uiSize={uiSize} tone={tone} mono={mono} disabled={disabled} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-row border border-line-soft bg-canvas px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="text-micro text-ink-4">原位编辑（EditableText）</div>
          <EditableText value={editable} disabled={disabled} mono={mono} uiSize={uiSize} onCommit={(n) => { setEditable(n); notify(`已更新标题为「${n}」`); }} />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-meta text-ink-2">安静回执</span>
          <Switch checked={enabled} disabled={disabled} label="启用安静回执" onChange={(n) => { setEnabled(n); notify(n ? "已启用安静回执" : "已关闭安静回执"); }} />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl options={["day", "week", "month"] as const} value={viewMode} labels={{ day: "日视图", week: "周视图", month: "月视图" }} onChange={setViewMode} />
        <SelectField
          ariaLabel="选择挂载空间" disabled={disabled} size={uiSize === "xs" ? "sm" : "md"} tone={tone} value={spaceVal}
          onValueChange={(v) => { setSpaceVal(v); notify(`已切换空间选项：${v}`); }}
          options={[
            { value: "space-studio", label: "摄影工作室空间" },
            { value: "space-podcast", label: "播客企划空间" },
            { value: "space-reading", label: "长期阅读空间" },
            { value: "space-archived", label: "只读归档空间", disabled: true },
          ]}
          className="min-w-44"
        />
      </div>
    </div>
  );
}

function TimingNumberDemo({ running, prefix, stepDelta }: { running: boolean; prefix: string; stepDelta: number }) {
  const [liveRunning, setLiveRunning] = useState(running);
  const [startedAt, setStartedAt] = useState(() => Date.now() - 18400);
  const [count, setCount] = useState(1280);
  const activeRun = running || liveRunning;
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-line bg-surface p-4">
      <div className="flex flex-col gap-1.5">
        <span className="text-micro text-ink-4">实时耗时（ElapsedTime · IBM Plex Mono 400）</span>
        <div className="flex items-center gap-2">
          <ElapsedTime running={activeRun} startedAtMs={activeRun ? startedAt : undefined} elapsedMs={activeRun ? undefined : 18420} prefix={prefix || undefined} className="text-ui text-ink" />
          <Button size="xs" variant="secondary" onClick={() => { if (!liveRunning) setStartedAt(Date.now()); setLiveRunning((v) => !v); }}>
            {liveRunning ? <Stop size={11.5} /> : <Play size={11.5} />}<span>{liveRunning ? "暂停计时" : "开始计时"}</span>
          </Button>
          <Button size="xs" variant="quiet" onClick={() => setStartedAt(Date.now())}>归零</Button>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-micro text-ink-4">弹簧计数（AnimatedNumber）</span>
        <div className="flex items-center gap-2">
          <span className="font-mono text-title text-ink"><AnimatedNumber value={count} format={(n) => `${Math.round(n).toLocaleString()} 字`} /></span>
          <Button size="xs" variant="secondary" onClick={() => setCount((c) => Math.max(0, c - stepDelta))}>-{stepDelta}</Button>
          <Button size="xs" variant="primary" onClick={() => setCount((c) => c + stepDelta)}>+{stepDelta}</Button>
        </div>
      </div>
    </div>
  );
}

function OverlaysScrollDemo({ surface, sheetSide, modalAlign, scrollSize, notify }: { surface: SurfaceVariant; sheetSide: "left" | "right"; modalAlign: "center" | "top"; scrollSize: number; notify: (m: string) => void }) {
  const [modalOpen, setModalOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [selected, setSelected] = useState("动态笔记 · 展览动线");
  const rows = ["动态笔记 · 展览动线", "空间裁决 · 纸张选型", "本地目录 · /Photos/Autumn", "跟进清单 · 场馆照明", "记忆引用 · 观众反馈", "可复用流程 · 展前核查", "共享空间 · 协同草稿"];
  return (
    <div className="flex flex-col gap-3.5">
      <Block surface={surface} className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-ui font-medium text-ink">Block 表面容器 · surface="{surface}"</div>
          <div className="text-meta text-ink-3">1:1 映射 materials.css 材质阶梯，杜绝卡片叠卡片。</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Tooltip content="Base UI Dialog 浮层模态"><Button size="sm" variant="primary" onClick={() => setModalOpen(true)}>打开 OverlayModal</Button></Tooltip>
          <Tooltip content="支持滑动手势的侧边抽屉"><Button size="sm" variant="secondary" onClick={() => setSheetOpen(true)}>打开 OverlaySheet ({sheetSide === "left" ? "左侧" : "右侧"})</Button></Tooltip>
        </div>
      </Block>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-card border border-line bg-surface p-2">
          <div className="px-2 py-1 text-micro text-ink-4">GlideMenu 弹簧滑移高亮</div>
          <GlideMenu className="flex flex-col gap-0.5">
            {rows.slice(0, 4).map((item) => (
              <button key={item} data-menu-row type="button" onClick={() => { setSelected(item); notify(`已选中：${item}`); }} className="relative z-10 flex h-8 w-full items-center justify-between rounded-row px-2.5 text-left text-ui text-ink">
                <span className="truncate">{item}</span>
                {selected === item && <Check size={12.5} className="shrink-0 text-accent-ink" />}
              </button>
            ))}
          </GlideMenu>
        </div>
        <div className="rounded-card border border-line bg-surface p-2">
          <div className="px-2 py-1 text-micro text-ink-4">ScrollShadow 边缘柔光渐隐</div>
          <ScrollShadow size={scrollSize} className="h-36 px-1">
            <div className="flex flex-col gap-1 py-1">
              {rows.map((item, i) => (
                <div key={item} className="flex items-center justify-between rounded-row bg-canvas px-2.5 py-1.5 text-meta text-ink-2">
                  <span className="truncate">{item}</span><span className="font-mono text-micro text-ink-4">0{i + 1}</span>
                </div>
              ))}
            </div>
          </ScrollShadow>
        </div>
      </div>
      <OverlayModal open={modalOpen} align={modalAlign} label="浮层模态示例" onClose={() => setModalOpen(false)}>
        <div className="flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-subhead font-medium text-ink">OverlayModal 实景预览</h3>
            <IconButton size="xs" aria-label="关闭弹窗" onClick={() => setModalOpen(false)}><X size={14} /></IconButton>
          </div>
          <p className="text-ui leading-prose text-ink-2">采用液态玻璃边框与焦平面锁定，按 Esc 或点击遮罩即可安全恢复触发按钮焦点。</p>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="quiet" onClick={() => setModalOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => { setModalOpen(false); notify("已确认 OverlayModal 操作"); }}>确认继续</Button>
          </div>
        </div>
      </OverlayModal>
      <OverlaySheet open={sheetOpen} side={sheetSide} label="侧边抽屉示例" onClose={() => setSheetOpen(false)}>
        <div className="mat-sheet flex h-full w-80 max-w-full flex-col justify-between rounded-sheet p-4">
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <span className="text-ui font-medium text-ink">OverlaySheet · {sheetSide === "left" ? "左抽屉" : "右抽屉"}</span>
              <IconButton size="xs" aria-label="关闭抽屉" onClick={() => setSheetOpen(false)}><X size={14} /></IconButton>
            </div>
            <p className="text-meta leading-relaxed text-ink-2">严格将抽屉层级置于遮罩之上，适配 390px 窄屏单手滑出与键盘焦点恢复。</p>
          </div>
          <Button variant="secondary" onClick={() => setSheetOpen(false)}>关闭抽屉</Button>
        </div>
      </OverlaySheet>
    </div>
  );
}

function DomainIconsDemo({ active, variant, size, notify }: { active: boolean; variant: "regular" | "duotone"; size: number; notify: (m: string) => void }) {
  const [picked, setPicked] = useState<SilanUiIconId>("memory");
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {SILAN_UI_ICON_IDS.map((id) => {
          const on = picked === id;
          return (
            <button key={id} type="button" onClick={() => { setPicked(id); notify(`图标 ${id}（${ICON_ZH[id]}）`); }}
              className={`flex flex-col items-center gap-1.5 rounded-row border px-2 py-2 text-center transition-colors ${on ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line-soft bg-surface text-ink-2 hover:bg-hover hover:text-ink"}`}>
              <SilanUiIcon name={id} size={size} active={active || on} variant={variant} />
              <span className="w-full truncate text-micro">{ICON_ZH[id]}</span>
              <span className="w-full truncate font-mono text-micro text-ink-4">{id}</span>
            </button>
          );
        })}
      </div>
      <Snippet label="当前选中" code={`<SilanUiIcon name="${picked}" size={${size}} ${active ? "active " : ""}variant="${variant}" />`} />
    </div>
  );
}

export const CORE_BRAND_STORIES: readonly ComponentStoryEntry[] = [
  defineStory({
    id: "button", name: "Button, IconButton, ActionIcon", titleZh: "按钮与工具栏图标按钮",
    tier: "core", importPath: "@silan/ui/core", summary: "6px 建筑圆角按钮体系，覆盖五种语义变体、加载态、圆形/方角图标按钮及工具栏分组。", keywords: ["button", "iconbutton", "actionicon", "按钮", "工具栏"],
    initialProps: { variant: "primary" as "primary" | "secondary" | "ghost" | "quiet" | "danger", size: "sm" as "xs" | "sm" | "md", loading: false, disabled: false, label: "确认并写入" },
    controls: [sel("variant", "语义变体", [["primary", "主按钮 primary"], ["secondary", "次按钮 secondary"], ["ghost", "幽灵 ghost"], ["quiet", "静默 quiet"], ["danger", "警示 danger"]]), sel("size", "尺寸规格", [["xs", "xs (24px)"], ["sm", "sm (28px)"], ["md", "md (32px)"]]), bool("loading", "加载中 loading"), bool("disabled", "禁用 disabled"), txt("label", "按钮文案", "输入按钮文字…")],
    api: [api("variant", '"primary" | "secondary" | "ghost" | "quiet" | "danger"', '"secondary"', "按钮视觉层级与语义"), api("size", '"xs" | "sm" | "md"', '"sm"', "高度规格（移动端自动放大热区）"), api("loading", "boolean", "false", "展示旋转指示器并自动锁定点击"), api("tooltip", "ReactNode", "undefined", "ActionIcon 专属悬停提示气泡")],
    renderPreview: (p, ctx) => (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant={p.variant} size={p.size} loading={p.loading} disabled={p.disabled} onClick={() => ctx.notify(`触发主按钮：${p.label}`)}>
            <Check size={13} weight="bold" /><span>{p.label || "确认并写入"}</span>
          </Button>
          <Button variant="secondary" size={p.size} disabled={p.disabled} onClick={() => ctx.notify("触发次级操作")}>稍后处理</Button>
          <Button variant="quiet" size={p.size} disabled={p.disabled} onClick={() => ctx.notify("触发静默取消")}>取消</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <IconButton size={p.size} shape="round" active aria-label="新建动态笔记" disabled={p.disabled} onClick={() => ctx.notify("点击圆形 IconButton")}><NotePencil size={15} /></IconButton>
          <IconButton size={p.size} shape="control" aria-label="工作区设置" disabled={p.disabled} onClick={() => ctx.notify("点击方角 IconButton")}><GearSix size={15} /></IconButton>
          <ActionIconGroup variant="porcelain">
            <ActionIcon size={p.size} loading={p.loading} disabled={p.disabled} tooltip="快速编辑" icon={<PencilSimple size={14} />} onClick={() => ctx.notify("触发 ActionIcon：编辑")} />
            <ActionIcon size={p.size} disabled={p.disabled} tooltip="复制链接" icon={<Copy size={14} />} onClick={() => ctx.notify("触发 ActionIcon：复制")} />
            <ActionIcon size={p.size} disabled={p.disabled} tooltip="重新同步" icon={<ArrowClockwise size={14} />} onClick={() => ctx.notify("触发 ActionIcon：刷新")} />
          </ActionIconGroup>
        </div>
      </div>
    ),
    renderMatrix: (ctx) => makeMatrix([
      <div className="flex flex-wrap items-center gap-2"><Button variant="primary">确认执行</Button><Button variant="secondary">取消</Button></div>,
      <div className="flex flex-wrap items-center gap-2"><Button variant="secondary" className="bg-inset">悬停次按钮</Button><ActionIcon variant="porcelain" tooltip="悬停提示" icon={<NotePencil size={14} />} /></div>,
      <div className="flex flex-wrap items-center gap-2"><Button variant="primary" className="ring-2 ring-ring-accent ring-offset-2 ring-offset-page">键盘聚焦态</Button><IconButton active aria-label="激活图标"><GearSix size={15} /></IconButton></div>,
      <div className="flex flex-wrap items-center gap-2"><Button variant="primary" disabled>不可提交</Button><Button variant="secondary" disabled>已锁定</Button></div>,
      <div className="flex flex-wrap items-center gap-2"><Button variant="primary" loading>正在同步</Button><ActionIcon loading variant="porcelain" aria-label="处理中" /></div>,
      <Button variant="danger" onClick={() => ctx.notify("触发警示操作")}><WarningCircle size={13} /><span>彻底遗忘此条目</span></Button>,
      <Button variant="primary">确认将本轮四份动态笔记修订写入秋季展览个人空间</Button>,
      <div className="flex flex-wrap items-center gap-2"><Button variant="primary" size="sm">确认</Button><Button variant="secondary" size="sm">暂缓</Button><ActionIconGroup><ActionIcon size="xs" icon={<Copy size={13} />} aria-label="复制" /><ActionIcon size="xs" icon={<Plus size={13} />} aria-label="新增" /></ActionIconGroup></div>,
    ]),
    buildCode: (p) => `import { Button, IconButton, ActionIcon } from "@silan/ui/core";\nimport { Check } from "@silan/ui/icons";\n\n<Button variant="${p.variant}" size="${p.size}"${p.loading ? " loading" : ""}${p.disabled ? " disabled" : ""}>\n  <Check size={13} weight="bold" />\n  <span>${p.label}</span>\n</Button>`,
  }),

  defineStory({
    id: "badge-tag", name: "Badge, TokenTag, Hotkey", titleZh: "状态徽章、标签与快捷键帽",
    tier: "core", importPath: "@silan/ui/core", summary: "五种语义色徽章、可移除元数据胶囊标签及 IBM Plex Mono 400 键盘按键帽。", keywords: ["badge", "tokentag", "hotkey", "kbd", "徽章", "标签", "快捷键"],
    initialProps: { tone: "accent" as SilanTone, pill: true, mono: false, removable: true, label: "勿忘我钴蓝" },
    controls: [sel("tone", "色彩语义", ALL_TONES.map((t) => [t, `${t} · ${TONE_LABELS[t]}`])), bool("pill", "全圆胶囊 pill"), bool("mono", "等宽字体 mono"), bool("removable", "标签可移除"), txt("label", "主徽章文案")],
    api: [api("tone", '"neutral" | "accent" | "green" | "amber" | "red"', '"neutral"', "五档克制瓷面语义色"), api("pill", "boolean", "false", "切换 6px 圆角徽章或全圆胶囊"), api("onRemove", "() => void", "undefined", "TokenTag 传入后显示移除按钮"), api("keys", "string | readonly string[]", "undefined", "Hotkey 组合键如 mod+k")],
    renderPreview: (p, ctx) => <BadgeTagDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <div className="flex flex-wrap items-center gap-1.5"><Badge tone="accent" pill>生效中</Badge><TokenTag>空间标签</TokenTag><Hotkey keys="mod+k" /></div>,
      <div className="flex flex-wrap items-center gap-1.5"><TokenTag tone="accent" onRemove={() => undefined}>可关闭标签</TokenTag><Hotkey keys="mod+enter" /></div>,
      <div className="flex flex-wrap items-center gap-1.5"><Badge tone="accent" className="ring-2 ring-ring-accent">已选中筛选</Badge><TokenTag tone="accent" mono>tag:daily</TokenTag></div>,
      <div className="flex flex-wrap items-center gap-1.5 opacity-50"><Badge tone="neutral">只读归档</Badge><TokenTag>锁定分类</TokenTag></div>,
      <div className="flex flex-wrap items-center gap-1.5"><Badge tone="accent" pill>同步中…</Badge><TokenTag mono>epoch:19</TokenTag></div>,
      <div className="flex flex-wrap items-center gap-1.5"><Badge tone="red">凭据已拦截</Badge><TokenTag tone="amber">超出单次上限</TokenTag></div>,
      <TokenTag tone="neutral" onRemove={() => undefined}>秋季摄影展布展清单与场馆灯光沟通记录</TokenTag>,
      <div className="flex flex-wrap items-center gap-1.5"><Badge tone="green" pill>已验证</Badge><TokenTag size="xs" mono>daily:2026-10-18</TokenTag><Hotkey keys="esc" size="xs" /></div>,
    ]),
    buildCode: (p) => `import { Badge, TokenTag, Hotkey } from "@silan/ui/core";\n\n<Badge tone="${p.tone}"${p.pill ? " pill" : ""}${p.mono ? " mono" : ""}>${p.label}</Badge>\n<TokenTag tone="${p.tone}"${p.removable ? " onRemove={() => {}}" : ""}>本地优先</TokenTag>\n<Hotkey keys="mod+k" />`,
  }),

  defineStory({
    id: "inputs", name: "Input, EditableText, Switch, SegmentedControl, SelectField", titleZh: "表单输入与选择器套件",
    tier: "core", importPath: "@silan/ui/core", summary: "单行输入、原位文本编辑、触感开关、弹簧滑块分段控件与 Base UI 瓷白下拉选择器。", keywords: ["input", "switch", "select", "segmented", "editable", "表单", "输入框"],
    initialProps: { uiSize: "md" as "xs" | "sm" | "md", tone: "field" as "field" | "surface" | "canvas" | "page", mono: false, disabled: false, placeholder: "输入空间名称或检索词…" },
    controls: [sel("uiSize", "控件尺寸", [["xs", "xs"], ["sm", "sm"], ["md", "md"]]), sel("tone", "底色层次", [["field", "field"], ["surface", "surface"], ["canvas", "canvas"], ["page", "page"]]), bool("mono", "等宽模式 mono"), bool("disabled", "禁用 disabled"), txt("placeholder", "占位文案")],
    api: [api("uiSize", '"xs" | "sm" | "md"', '"md"', "Input / EditableText 高度规格"), api("tone", '"page" | "field" | "surface" | "canvas"', '"field"', "表面底色层次 token"), api("onCommit", "(next: string) => void", "undefined", "EditableText 回车或失焦提交"), api("options", "readonly SelectFieldOption[]", "required", "SelectField 选项列表（替代原生 select）")],
    renderPreview: (p, ctx) => <InputsDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <Input uiSize="sm" defaultValue="播客企划空间" aria-label="常态输入" />,
      <EditableText value="悬停显示编辑铅笔图标" />,
      <Input uiSize="sm" defaultValue="聚焦高亮边框" className="border-line-strong ring-2 ring-ring-accent" aria-label="聚焦输入" />,
      <div className="flex items-center gap-3"><Input uiSize="sm" disabled value="只读归档目录" aria-label="禁用输入" /><Switch checked={false} disabled label="禁用开关" onChange={() => undefined} /></div>,
      <div className="flex items-center gap-2"><Input uiSize="sm" defaultValue="正在校验密钥名…" aria-label="校验中" /><Badge tone="accent">校验中</Badge></div>,
      <div className="flex flex-col gap-1"><Input uiSize="sm" defaultValue="bad key!" className="border-line-danger" aria-label="错误输入" /><span className="text-micro text-red">仅允许大写字母、数字与下划线</span></div>,
      <div className="flex flex-col gap-2"><EditableText value="二零二六秋季独立书店巡展合作条款与场馆布展时间表草案" /><SegmentedControl options={["a", "b", "c"] as const} value="a" labels={{ a: "全部笔记", b: "个人空间", c: "共享协作" }} onChange={() => undefined} /></div>,
      <div className="flex flex-col gap-2"><Input uiSize="sm" defaultValue="390px 移动端输入框" aria-label="窄屏输入" /><SelectField ariaLabel="窄屏选择" size="sm" value="s1" options={[{ value: "s1", label: "摄影工作室空间" }, { value: "s2", label: "阅读笔记空间" }]} /></div>,
    ]),
    buildCode: (p) => `import { Input, EditableText, Switch, SegmentedControl, SelectField } from "@silan/ui/core";\n\n<Input uiSize="${p.uiSize}" tone="${p.tone}"${p.mono ? " mono" : ""}${p.disabled ? " disabled" : ""} placeholder="${p.placeholder}" />`,
  }),

  defineStory({
    id: "copy-snippet", name: "CopyButton, Snippet, Descriptions", titleZh: "命令片段、复制按钮与键值摘要表",
    tier: "core", importPath: "@silan/ui/core", summary: "防抖动等宽复制按钮、瓷白命令条以及扁平网格审计元数据表。", keywords: ["copy", "snippet", "descriptions", "复制", "命令条", "属性表"],
    initialProps: { columns: "2" as "1" | "2" | "3", bordered: true, compact: false, symbol: "$", code: "pnpm add @silan/ui" },
    controls: [sel("columns", "Descriptions 列数", [["1", "1 列"], ["2", "2 列"], ["3", "3 列"]]), bool("bordered", "显示外框 bordered"), bool("compact", "紧凑间距 compact"), txt("symbol", "命令前缀 symbol"), txt("code", "命令片段 code")],
    api: [api("text / code", "string", '""', "待复制文本或命令片段内容"), api("iconOnly", "boolean", "false", "CopyButton 仅显示图标模式"), api("columns", "1 | 2 | 3", "2", "Descriptions 响应式网格列数"), api("items", "readonly DescriptionItem[]", "required", "键值对列表，支持 mono 标记")],
    renderPreview: (p, ctx) => (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Snippet label="安装" symbol={p.symbol || undefined} code={p.code} onCopied={(ok) => ctx.notify(ok ? "命令已复制到剪贴板" : "复制失败")} className="min-w-0 flex-1" />
          <CopyButton text={p.code} size="sm" onCopied={(ok) => ctx.notify(ok ? "已复制文本" : "复制失败")} />
          <CopyButton text={p.code} size="sm" iconOnly ariaLabel="仅图标复制" />
        </div>
        <Descriptions columns={Number(p.columns) as 1 | 2 | 3} bordered={p.bordered} compact={p.compact} items={[
          { label: "组件包", value: "@silan/ui", mono: true },
          { label: "色彩体系", value: "纯瓷白 #FFFFFF / 曜石黑 #0E0E0F" },
          { label: "主题强调色", value: "#2F5FA8（勿忘我钴蓝）", mono: true },
          { label: "运行契约", value: "Pure Props-Only · 零后端耦合" },
        ]} />
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <Snippet symbol="$" code="pnpm --filter @silan/ui test" />,
      <div className="flex items-center gap-2"><CopyButton text="silan" label="复制指令" className="bg-hover text-ink" /><CopyButton text="silan" iconOnly className="bg-hover text-ink" /></div>,
      <Snippet code="import { Button } from '@silan/ui/core'" className="ring-2 ring-ring-accent" />,
      <div className="flex items-center gap-2"><CopyButton text="" disabled /><Snippet code="" /></div>,
      <Descriptions compact columns={2} items={[{ label: "同步状态", value: <Badge tone="accent">索引更新中…</Badge> }, { label: "版本", value: "rev #48", mono: true }]} />,
      <Descriptions compact columns={1} items={[{ label: "校验异常", value: <span className="text-red">剪贴板权限受限，请手动选中复制</span> }]} />,
      <Snippet label="路径" code="/Users/linxi/Documents/秋季独立摄影展筹备与纸质画册印前核对清单/manifest.json" />,
      <Descriptions compact columns={2} items={[{ label: "空间", value: "摄影工作室" }, { label: "修订", value: "v12", mono: true }]} />,
    ]),
    buildCode: (p) => `import { Snippet, CopyButton, Descriptions } from "@silan/ui/core";\n\n<Snippet symbol="${p.symbol}" code="${p.code}" />\n<Descriptions columns={${p.columns}} bordered={${p.bordered}} compact={${p.compact}} items={[{ label: "包名", value: "@silan/ui", mono: true }]} />`,
  }),

  defineStory({
    id: "timing-number", name: "ElapsedTime, AnimatedNumber", titleZh: "流式耗时计时与弹簧数字",
    tier: "core", importPath: "@silan/ui/core", summary: "仅在 running=true 时按需跳动的 IBM Plex Mono 400 耗时器与 Motion 弹簧插值数字。", keywords: ["elapsed", "timer", "number", "spring", "计时", "数字"],
    initialProps: { running: true, prefix: "耗时", stepDelta: 64 },
    controls: [bool("running", "保持计时 running"), txt("prefix", "前缀文案"), rng("stepDelta", "步进增量", 10, 200, 10)],
    api: [api("running", "boolean", "false", "仅在为 true 且未传入 elapsedMs 时定时刷新"), api("startedAtMs", "number", "undefined", "计时起点时间戳（毫秒）"), api("value", "number", "required", "AnimatedNumber 目标数值"), api("format", "(n: number) => string", "toLocaleString", "自定义格式化函数")],
    renderPreview: (p) => <TimingNumberDemo {...p} />,
    renderMatrix: () => makeMatrix([
      <div className="flex items-center gap-4"><ElapsedTime elapsedMs={3240} prefix="耗时" /><span className="font-mono text-ui text-ink"><AnimatedNumber value={420} /></span></div>,
      <div className="inline-flex items-center gap-2 rounded-row bg-hover px-2.5 py-1"><ElapsedTime elapsedMs={12800} prefix="交互预览" /></div>,
      <div className="inline-flex items-center gap-2 rounded-row px-2.5 py-1 ring-2 ring-ring-accent"><ElapsedTime elapsedMs={65200} prefix="已选指标" /></div>,
      <div className="flex items-center gap-3 opacity-50"><ElapsedTime running={false} elapsedMs={0} prefix="已停止" /><AnimatedNumber value={0} className="font-mono text-meta" /></div>,
      <div className="flex items-center gap-2"><span className="size-1.5 rounded-full bg-accent animate-pulse" /><ElapsedTime running startedAtMs={Date.now() - 4100} prefix="流式执行" /></div>,
      <div className="flex items-center gap-2 text-red"><ElapsedTime elapsedMs={90500} prefix="超时中断" className="text-red" /><Badge tone="red">90s 上限</Badge></div>,
      <div className="flex flex-wrap items-center gap-3"><ElapsedTime elapsedMs={184200} prefix="本轮多步检索与修订累计耗时" /><AnimatedNumber value={128490} format={(n) => `共检索 ${Math.round(n).toLocaleString()} 条本地片段`} className="text-meta text-ink-2" /></div>,
      <div className="flex items-center justify-between gap-2"><ElapsedTime running startedAtMs={Date.now() - 8200} prefix="计时" /><AnimatedNumber value={98} format={(n) => `${Math.round(n)}%`} className="font-mono text-ui text-ink" /></div>,
    ]),
    buildCode: (p) => `import { ElapsedTime, AnimatedNumber } from "@silan/ui/core";\n\n<ElapsedTime running={${p.running}} prefix="${p.prefix}" />\n<AnimatedNumber value={1280} format={(n) => \`\${Math.round(n)} 字\`} />`,
  }),

  defineStory({
    id: "code-diff", name: "CodeDiff", titleZh: "语义差异对照视图",
    tier: "core", importPath: "@silan/ui/core", summary: "支持单栏统一视图与双栏并排对照切换的瓷面代码/文本差异审阅器。", keywords: ["diff", "code", "compare", "差异", "对比"],
    initialProps: { mode: "unified" as "unified" | "split", title: "space-policy.ts", showEmpty: false },
    controls: [sel("mode", "视图模式", [["unified", "单栏视图 unified"], ["split", "双栏对照 split"]]), txt("title", "标题文件名"), bool("showEmpty", "空差异态")],
    api: [api("before / after", "string", "undefined", "原始与修订后文本，自动计算行级 diff"), api("unifiedDiff", "string", "undefined", "直接传入标准 unified diff 补丁"), api("mode", '"unified" | "split"', '"unified"', "默认单栏或双栏对照模式"), api("title", "string", '"内容差异"', "顶栏标题文案")],
    renderPreview: (p) => <CodeDiff title={p.title} mode={p.mode} before={p.showEmpty ? undefined : SAMPLE_BEFORE} after={p.showEmpty ? undefined : SAMPLE_AFTER} />,
    renderMatrix: () => makeMatrix([
      <CodeDiff title="policy.ts" before="maxFiles: 2" after="maxFiles: 4" maxHeightClass="max-h-32" />,
      <CodeDiff title="split-preview.ts" mode="split" before="mode: 'manual'" after="mode: 'quiet'" maxHeightClass="max-h-32" />,
      <CodeDiff title="selected-diff.ts" before="v1" after="v2" maxHeightClass="max-h-32" className="ring-2 ring-ring-accent" />,
      <CodeDiff title="no-change.md" maxHeightClass="max-h-28" />,
      <CodeDiff title="streaming-patch.ts" unifiedDiff={"@@ -1,2 +1,3 @@\n const ready = true;\n+const syncing = true;"} maxHeightClass="max-h-32" />,
      <CodeDiff title="conflict-warning.md" unifiedDiff={"@@ -4,2 +4,2 @@\n-远端版本：周四下午三点开馆\n+本地版本：周五上午十点预展"} maxHeightClass="max-h-32" className="border-line-danger" />,
      <CodeDiff title="秋季展览布展说明与动线调整记录.md" before="原定于东侧入口摆放三组木质展台并悬挂手写导览牌。" after="调整为东侧入口摆放两组低矮石材展台并新增无障碍语音导览二维码牌。" maxHeightClass="max-h-36" />,
      <CodeDiff title="mobile-diff.ts" mode="split" before="limit = 2" after="limit = 5" maxHeightClass="max-h-36" />,
    ]),
    buildCode: (p) => `import { CodeDiff } from "@silan/ui/core";\n\n<CodeDiff title="${p.title}" mode="${p.mode}" before={beforeText} after={afterText} />`,
  }),

  defineStory({
    id: "overlays-scroll", name: "OverlayModal, OverlaySheet, GlideMenu, ScrollShadow, Tooltip, Block", titleZh: "浮层、抽屉、滑移菜单与容器材质",
    tier: "core", importPath: "@silan/ui/core", summary: "完整的浮层与容器积木：Base UI 模态弹窗、侧边抽屉、GPU 滑移菜单、边缘渐隐滚动与 Block 材质面。", keywords: ["modal", "sheet", "drawer", "glide", "scrollshadow", "tooltip", "block", "浮层", "抽屉"],
    initialProps: { surface: "porcelain" as SurfaceVariant, sheetSide: "right" as "left" | "right", modalAlign: "center" as "center" | "top", scrollSize: 24 },
    controls: [sel("surface", "Block 材质面", [["porcelain", "porcelain 瓷面"], ["subtle", "subtle 轻面"], ["inset", "inset 内凹"], ["dashed", "dashed 虚线"], ["glass", "glass 液态玻璃"]]), sel("sheetSide", "抽屉方向", [["left", "左侧 left"], ["right", "右侧 right"]]), sel("modalAlign", "弹窗对齐", [["center", "居中 center"], ["top", "顶对齐 top"]]), rng("scrollSize", "渐隐羽化 px", 12, 40, 4, "px")],
    api: [api("open / onClose", "boolean / () => void", "required", "OverlayModal 与 OverlaySheet 受控开关"), api("side", '"left" | "right"', '"right"', "OverlaySheet 滑入与手势关闭方向"), api("orientation / size", '"vertical" | "horizontal" / number', '"vertical" / 24', "ScrollShadow 渐隐方向与羽化像素"), api("surface", '"porcelain" | "subtle" | "inset" | "dashed" | "glass"', '"porcelain"', "Block（@silan/ui/workspace）表面材质")],
    renderPreview: (p, ctx) => <OverlaysScrollDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <Block surface="porcelain" padding="compact"><span className="text-meta text-ink">porcelain 标准瓷面容器</span></Block>,
      <Tooltip content="悬停可见液态玻璃气泡"><Button size="xs" variant="secondary">悬停查看 Tooltip</Button></Tooltip>,
      <Block surface="glass" padding="compact" className="ring-2 ring-ring-accent"><span className="text-meta text-ink">glass 聚焦浮层表面</span></Block>,
      <Block surface="dashed" padding="compact" className="opacity-60"><span className="text-meta text-ink-3">dashed 尚未挂载内容</span></Block>,
      <ScrollShadow className="h-20 rounded-row border border-line bg-surface p-2"><div className="space-y-1 text-meta text-ink-2"><div>第 1 项 · 索引建立中</div><div>第 2 项 · 读取目录</div><div>第 3 项 · 等待回执</div><div>第 4 项 · 准备就绪</div></div></ScrollShadow>,
      <Block surface="inset" padding="compact" className="border border-line-danger"><span className="text-meta text-red">浮层挂载边界异常：已安全回退行内面板</span></Block>,
      <GlideMenu className="rounded-row border border-line bg-surface p-1"><button data-menu-row type="button" className="relative z-10 w-full rounded-row px-2 py-1.5 text-left text-meta text-ink">秋季独立书店巡展合作条款与场馆排期完整备忘录</button></GlideMenu>,
      <Block surface="subtle" padding="compact"><div className="flex items-center justify-between gap-2 text-meta"><span>390px 抽屉摘要</span><Badge tone="accent">就绪</Badge></div></Block>,
    ]),
    buildCode: (p) => `import { OverlayModal, OverlaySheet, GlideMenu, ScrollShadow, Tooltip } from "@silan/ui/core";\nimport { Block } from "@silan/ui/workspace";\n\n<Block surface="${p.surface}">\n  <ScrollShadow size={${p.scrollSize}} className="h-40">{/* items */}</ScrollShadow>\n</Block>`,
  }),

  defineStory({
    id: "qr-code", name: "QrCodeSvg", titleZh: "纯 SVG 配对二维码",
    tier: "core", importPath: "@silan/ui/core", summary: "基于 uqr 的零外部请求、声明式单 Path SVG 二维码组件，用于局域网设备安全配对。", keywords: ["qr", "qrcode", "pairing", "二维码", "配对"],
    initialProps: { value: "silan://pair?host=studio.local&epoch=42", size: 148, label: "设备配对二维码" },
    controls: [txt("value", "编码内容 payload", "输入配对链接或 URL…"), rng("size", "像素尺寸 size", 96, 220, 4, "px"), txt("label", "无障碍说明 label")],
    api: [api("value", "string", "required", "待编码字符串，空值自动降级为占位框"), api("size", "number", "148", "SVG 宽高像素尺寸"), api("label", "string", '"配对二维码"', "SVG role=img 的 aria-label")],
    renderPreview: (p) => (
      <div className="flex flex-wrap items-center gap-5">
        <QrCodeSvg value={p.value} size={p.size} label={p.label} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Badge tone="accent" pill>ECC-M · 4 格静区</Badge>
          <p className="text-ui text-ink-2">纯前端矩阵编码，不向任何第三方服务发送配对载荷。</p>
          <Snippet label="当前载荷" code={p.value || "(空值占位态)"} />
        </div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <QrCodeSvg value="silan://pair?node=desk-01" size={96} />,
      <QrCodeSvg value="https://silan.local/invite" size={96} className="shadow-card" />,
      <QrCodeSvg value="silan://pair?focus=1" size={96} className="ring-2 ring-ring-accent" />,
      <div className="opacity-45"><QrCodeSvg value="silan://pair?expired=1" size={96} /></div>,
      <div className="flex items-center gap-3"><QrCodeSvg value="" size={88} /><Badge tone="accent">生成令牌中…</Badge></div>,
      <div className="flex items-center gap-3"><QrCodeSvg value="" size={88} className="border-line-danger text-red" /><span className="text-meta text-red">配对令牌已失效</span></div>,
      <QrCodeSvg value="silan://pair?space=autumn-exhibition-2026&host=192.168.1.42:8787&scope=read-notes-and-today" size={108} />,
      <div className="flex items-center gap-3"><QrCodeSvg value="silan://pair?mobile=390" size={92} /><span className="text-meta text-ink-2">手机扫码即可建立加密会话</span></div>,
    ]),
    buildCode: (p) => `import { QrCodeSvg } from "@silan/ui/core";\n\n<QrCodeSvg value="${p.value}" size={${p.size}} label="${p.label}" />`,
  }),

  defineStory({
    id: "silan-logo", name: "SilanLogo", titleZh: "勿忘我标准标志与自然动效",
    tier: "brand", importPath: "@silan/ui/brand", summary: "Canon C-B 1/4 勿忘我液态玻璃标志，支持三种构型与完整自然流体动效状态机。", keywords: ["logo", "brand", "forget-me-not", "cobalt", "标志", "勿忘我"],
    initialProps: { variant: "quarter-glass" as SilanLogoVariant, state: "idle" as SilanMotionState, size: 64 },
    controls: [sel("variant", "构型 variant", [["quarter-glass", "无框液态玻璃 quarter-glass"], ["cobalt", "钴蓝圆角砖 cobalt"], ["mono", "单色线面 mono"]]), sel("state", "动效状态 state", [["idle", "静息 idle"], ["wind", "微风 wind"], ["thinking", "思考 thinking"], ["working", "执行 working"], ["done", "完成 done"], ["dew", "凝露 dew"], ["bloom", "舒展 bloom"], ["water", "水韵 water"]]), rng("size", "尺寸 size", 24, 128, 4, "px")],
    api: [api("variant", '"cobalt" | "quarter-glass" | "mono"', '"cobalt"', "钴蓝砖、无框玻璃或单色剪影"), api("state", '"idle" | "wind" | "dew" | "bloom" | "water" | "thinking" | "working" | "done"', '"idle"', "驱动 silan-motion.css 的自然动效状态"), api("size", "number", "24", "渲染像素宽高")],
    renderPreview: (p) => (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-around gap-6 rounded-card border border-line bg-surface p-5">
          <div className="flex flex-col items-center gap-2">
            <SilanLogo variant={p.variant} state={p.state} size={p.size} />
            <span className="font-mono text-micro text-ink-3">{p.variant} · {p.state} · {p.size}px</span>
          </div>
          <div className="flex items-center gap-5 border-l border-line-soft pl-6">
            {(["quarter-glass", "cobalt", "mono"] as const).map((v) => (
              <div key={v} className="flex flex-col items-center gap-1.5">
                <SilanLogo variant={v} state={p.state} size={36} className="text-ink" />
                <span className="font-mono text-micro text-ink-4">{v}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(["idle", "wind", "thinking", "working", "done"] as const).map((st) => (
            <div key={st} className="flex items-center gap-2 rounded-row border border-line-soft bg-canvas px-2.5 py-1.5">
              <SilanLogo variant="quarter-glass" state={st} size={24} /><span className="font-mono text-micro text-ink-2">{st}</span>
            </div>
          ))}
        </div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <SilanLogo variant="quarter-glass" state="idle" size={44} />,
      <SilanLogo variant="quarter-glass" state="wind" size={44} />,
      <div className="inline-flex rounded-drawer p-1.5 ring-2 ring-ring-accent"><SilanLogo variant="cobalt" size={40} /></div>,
      <SilanLogo variant="mono" size={40} className="text-ink-4 opacity-50" />,
      <div className="flex items-center gap-3"><SilanLogo variant="quarter-glass" state="thinking" size={40} /><SilanLogo variant="quarter-glass" state="working" size={40} /></div>,
      <div className="flex items-center gap-2"><SilanLogo variant="mono" size={32} className="text-red" /><span className="text-meta text-red">离线降级单色态</span></div>,
      <div className="flex items-center gap-3"><SilanLogo variant="cobalt" size={32} /><span className="text-ui text-ink">Silan · 本地优先个人智能操作系统（勿忘我钴蓝专属主脑标识）</span></div>,
      <div className="flex items-center justify-between"><SilanLogo variant="cobalt" size={28} /><SilanLogo variant="quarter-glass" state="done" size={32} /><SilanLogo variant="mono" size={26} /></div>,
    ]),
    buildCode: (p) => `import { SilanLogo } from "@silan/ui/brand";\n\n<SilanLogo variant="${p.variant}" state="${p.state}" size={${p.size}} />`,
  }),

  defineStory({
    id: "agent-totem", name: "AgentTotem", titleZh: "瓷石协作者图腾工坊",
    tier: "brand", importPath: "@silan/ui/brand", summary: "8 种温润无口瓷石轮廓 × 8 种窑变釉色 × 6 种神态 × 3 种视线方向，确保勿忘我钴蓝专属于主脑。", keywords: ["totem", "agent", "avatar", "pebble", "图腾", "协作者", "瓷石"],
    initialProps: { seed: "editor-linxi", size: 64, state: "idle" as TotemState, gaze: "center" as TotemGazeId, shape: "auto" as "auto" | TotemShapeId, glaze: "auto" as "auto" | TotemGlazeId },
    controls: [txt("seed", "哈希种子 seed", "输入协作者标识…"), rng("size", "尺寸 size", 28, 96, 4, "px"), sel("state", "运行神态 state", [["idle", "静息 idle"], ["thinking", "思索 thinking"], ["working", "协作 working"], ["waiting", "等待 waiting"]]), sel("gaze", "视线方向 gaze", (Object.keys(TOTEM_GAZES) as TotemGazeId[]).map((g) => [g, `${TOTEM_GAZES[g].zh} (${g})`])), sel("shape", "器型覆盖 shape", [["auto", "按 seed 自动"], ...(Object.keys(TOTEM_SHAPES) as TotemShapeId[]).map((s): [string, string] => [s, `${TOTEM_SHAPES[s].zh} (${s})`])]), sel("glaze", "釉色覆盖 glaze", [["auto", "按 seed 自动"], ...(Object.keys(TOTEM_GLAZES) as TotemGlazeId[]).map((g): [string, string] => [g, `${TOTEM_GLAZES[g].zh} (${g})`])])],
    api: [api("seed", "string", '"silan-agent"', "确定性 FNV-1a 种子，保证同一协作者恒定形象"), api("spec", "Partial<TotemSpec>", "undefined", "手动覆写 shape / glaze / eyes / gaze"), api("state", '"idle" | "thinking" | "working" | "waiting"', '"idle"', "驱动眨眼与呼吸微动效"), api("size", "number", "28", "SVG 像素尺寸")],
    renderPreview: (p) => {
      const override = { gaze: p.gaze, ...(p.shape !== "auto" ? { shape: p.shape } : null), ...(p.glaze !== "auto" ? { glaze: p.glaze } : null) };
      const resolved = resolveTotemSpec(p.seed, override);
      return (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-5 rounded-card border border-line bg-surface p-4">
            <AgentTotem seed={p.seed} spec={override} size={p.size} state={p.state} />
            <Descriptions compact bordered={false} columns={2} className="min-w-0 flex-1" items={[
              { label: "器型", value: `${TOTEM_SHAPES[resolved.shape].zh} (${resolved.shape})` },
              { label: "釉色", value: `${TOTEM_GLAZES[resolved.glaze].zh} (${resolved.glaze})` },
              { label: "眼神", value: `${TOTEM_EYES[resolved.eyes].zh} · ${TOTEM_GAZES[resolved.gaze].zh}` },
              { label: "当前种子", value: p.seed || "silan-agent", mono: true },
            ]} />
          </div>
          <div>
            <div className="mb-2 text-micro text-ink-4">8 枚无口瓷石群像预览（8 器型 × 8 釉色）</div>
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
              {TOTEM_GALLERY.map((item) => (
                <div key={item.seed} className="flex flex-col items-center gap-1 rounded-row border border-line-soft bg-canvas p-2">
                  <AgentTotem seed={item.seed} spec={{ shape: item.shape, glaze: item.glaze, gaze: p.gaze }} size={38} state={p.state} />
                  <span className="truncate text-micro text-ink-2">{item.name}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    },
    renderMatrix: () => makeMatrix([
      <AgentTotem seed="default-pebble" size={44} state="idle" />,
      <AgentTotem seed="hover-pebble" size={44} spec={{ gaze: "right" }} />,
      <div className="inline-flex rounded-full p-1 ring-2 ring-ring-accent"><AgentTotem seed="focus-pebble" size={42} spec={{ eyes: "focused" }} /></div>,
      <div className="opacity-45"><AgentTotem seed="muted-pebble" size={44} spec={{ glaze: "bone" }} /></div>,
      <div className="flex items-center gap-3"><AgentTotem seed="think-bot" size={42} state="thinking" /><AgentTotem seed="work-bot" size={42} state="working" /></div>,
      <div className="flex items-center gap-2"><AgentTotem seed="wait-bot" size={40} state="waiting" spec={{ glaze: "clay" }} /><Badge tone="amber">等待人工确认</Badge></div>,
      <div className="flex items-center gap-2.5"><AgentTotem seed="long-zh" size={36} /><span className="text-meta text-ink">独立盲审协作者 · 仅查看当前选中段落与公开参考资料</span></div>,
      <div className="flex items-center justify-between gap-1">{TOTEM_GALLERY.slice(0, 5).map((it) => <AgentTotem key={it.seed} seed={it.seed} spec={{ shape: it.shape, glaze: it.glaze }} size={32} />)}</div>,
    ]),
    buildCode: (p) => `import { AgentTotem } from "@silan/ui/brand";\n\n<AgentTotem seed="${p.seed}" size={${p.size}} state="${p.state}" spec={{ gaze: "${p.gaze}"${p.shape !== "auto" ? `, shape: "${p.shape}"` : ""}${p.glaze !== "auto" ? `, glaze: "${p.glaze}"` : ""} }} />`,
  }),

  defineStory({
    id: "domain-icons", name: "SilanUiIcon", titleZh: "18 枚核心领域图标体系",
    tier: "brand", importPath: "@silan/ui/brand", summary: "与 Phosphor 1.5px 线宽严格对齐的 18 枚 Silan 专有语义图标，支持激活态勿忘我钴蓝柔染。", keywords: ["icon", "domain", "svg", "duotone", "图标", "领域图标"],
    initialProps: { active: false, variant: "regular" as "regular" | "duotone", size: 22 },
    controls: [bool("active", "激活钴蓝柔染 active"), sel("variant", "描边风格 variant", [["regular", "线性 regular"], ["duotone", "双色 duotone"]]), rng("size", "像素尺寸 size", 14, 36, 2, "px")],
    api: [api("name", "SilanUiIconId (18 canonical IDs)", "required", "领域语义图标标识，见 SILAN_UI_ICON_IDS"), api("active", "boolean", "false", "激活时切换为钴蓝 duotone 染底"), api("variant", '"regular" | "duotone"', '"regular"', "默认线性或双色填充"), api("size", "number", "18", "SVG 宽高像素")],
    renderPreview: (p, ctx) => <DomainIconsDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <div className="flex items-center gap-3 text-ink"><SilanUiIcon name="memory" size={20} /><SilanUiIcon name="dynamic-note" size={20} /><SilanUiIcon name="space" size={20} /></div>,
      <div className="flex items-center gap-3 text-accent-ink"><SilanUiIcon name="margin-note" size={20} variant="duotone" /><SilanUiIcon name="citation" size={20} variant="duotone" /></div>,
      <div className="flex items-center gap-3"><SilanUiIcon name="approval" size={22} active /><SilanUiIcon name="deliberate" size={22} active /></div>,
      <div className="flex items-center gap-3 text-ink-4 opacity-45"><SilanUiIcon name="forget" size={20} /><SilanUiIcon name="secret-vault" size={20} /></div>,
      <div className="flex items-center gap-3 text-accent"><SilanUiIcon name="model-routing" size={20} active className="animate-pulse" /><span className="text-meta text-ink-2">通道切换中…</span></div>,
      <div className="flex items-center gap-3 text-red"><SilanUiIcon name="privacy" size={20} variant="duotone" /><span className="text-meta text-red">敏感凭据边界</span></div>,
      <div className="flex flex-wrap items-center gap-2 text-meta text-ink-2"><SilanUiIcon name="federation" size={16} active /><span>跨设备端到端加密联邦同步与动态笔记修订归属</span></div>,
      <div className="grid grid-cols-6 gap-2 text-ink-2">{SILAN_UI_ICON_IDS.slice(0, 12).map((id) => <SilanUiIcon key={id} name={id} size={18} />)}</div>,
    ]),
    buildCode: (p) => `import { SilanUiIcon } from "@silan/ui/icons";\n\n<SilanUiIcon name="memory" size={${p.size}} ${p.active ? "active " : ""}variant="${p.variant}" />`,
  }),

  defineStory({
    id: "empty-states", name: "Empty, EmptyStateIllustration", titleZh: "品牌微插画与诚实空态",
    tier: "brand", importPath: "@silan/ui/brand", summary: "5 组纯 JSX 线描 + 勿忘我钴蓝点睛微插画，诚实表达欢迎、无结果、待确认门禁、彻底遗忘与离线运行。", keywords: ["empty", "illustration", "forgotten", "offline", "空态", "插画"],
    initialProps: { kind: "welcome" as EmptyStateKind, compact: false, showAction: true, title: "新的空间，从随手记下第一句开始" },
    controls: [sel("kind", "插画语义 kind", [["welcome", "welcome · 新空间"], ["no-results", "no-results · 暂无匹配"], ["approval-gate", "approval-gate · 确认门禁"], ["forgotten", "forgotten · 已彻底遗忘"], ["offline-relay", "offline-relay · 离线本地"]]), bool("compact", "紧凑模式 compact"), bool("showAction", "展示主动作按钮"), txt("title", "主标题 title")],
    api: [api("kind", '"welcome" | "no-results" | "approval-gate" | "forgotten" | "offline-relay"', '"welcome"', "五组规范品牌空态语义"), api("compact", "boolean", "false", "缩小插画与留白以适配抽屉或弹窗"), api("action", "ReactNode", "undefined", "底部行动引导槽位")],
    renderPreview: (p, ctx) => (
      <div className="flex flex-col gap-4">
        <div className="rounded-card border border-line bg-surface">
          <Empty
            kind={p.kind} compact={p.compact} title={p.title}
            description="所有本地文档与长期记忆均保留在你的设备上，支持随时审阅或彻底遗忘。"
            action={p.showAction ? <Button variant="primary" size="sm" onClick={() => ctx.notify(`触发空态动作：${p.kind}`)}><Plus size={13} /><span>开始第一步</span></Button> : undefined}
          />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {EMPTY_STATE_KINDS.map((k) => (
            <div key={k} className="flex flex-col items-center gap-1 rounded-row border border-line-soft bg-canvas p-2">
              <EmptyStateIllustration kind={k} compact /><span className="font-mono text-micro text-ink-4">{k}</span>
            </div>
          ))}
        </div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <Empty kind="welcome" compact title="新的个人空间" description="创建第一篇动态笔记或直接开始对话。" />,
      <Empty kind="no-results" compact title="未找到匹配内容" action={<Button size="xs" variant="secondary">清除筛选</Button>} />,
      <Empty kind="approval-gate" compact title="等待你的确认授权" description="外发前系统始终停在此门禁。" />,
      <Empty kind="forgotten" compact title="已彻底遗忘" description="原文、摘要与向量索引均已清除。" />,
      <Empty kind="offline-relay" compact title="正在重连本地宿主…" description="离线期间本地浏览与草稿编辑不受影响。" />,
      <Empty kind="offline-relay" compact title="连接中断 · 本地只读模式" action={<Button size="xs" variant="danger">立即重试</Button>} />,
      <Empty kind="forgotten" compact title="你请求的隐私记忆片段及其派生摘要已完成彻底遗忘并留存审计回执" description="该操作不可撤销，后续对话与空间检索均不再出现相关记录。" />,
      <Empty kind="approval-gate" compact title="待确认外发" action={<Button size="xs" variant="primary">查看详情</Button>} />,
    ]),
    buildCode: (p) => `import { Empty } from "@silan/ui/brand";\n\n<Empty kind="${p.kind}" compact={${p.compact}} title="${p.title}"${p.showAction ? ` action={<Button variant="primary" size="sm">开始第一步</Button>}` : ""} />`,
  }),
];
