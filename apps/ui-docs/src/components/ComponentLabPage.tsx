import { useMemo, useState } from "react";
import {
  Badge,
  Button,
  CopyButton,
  GlideMenu,
  IconButton,
  Input,
  OverlaySheet,
  ScrollShadow,
  SegmentedControl,
  SelectField,
  Switch,
  cn,
} from "@silan/ui/core";
import {
  ArrowCounterClockwise,
  Code,
  List,
  MagnifyingGlass,
  SlidersHorizontal,
  X,
} from "@silan/ui/icons";
import {
  CATEGORY_META,
  CATEGORY_ORDER,
  type ComponentCategory,
  type ComponentStoryEntry,
  type StoryControlSpec,
  type StoryRenderContext,
  type StudioTab,
  type StudioViewport,
} from "../lib/studioTypes";
import { ALL_STORIES, STORIES_BY_CATEGORY, findStoryById } from "../stories/allStories";
import { DesignTokensBoard } from "./DesignTokensBoard";

export interface ComponentLabPageProps {
  selectedStoryId: string;
  onSelectStory: (id: string) => void;
  dark: boolean;
  viewport: StudioViewport;
  onViewportChange: (v: StudioViewport) => void;
  notify: (msg: string) => void;
  onJumpToTab?: (tab: StudioTab) => void;
}

type LabViewMode = "playground" | "matrix";
type InspectorTab = "code" | "api";

function buildImportStatement(story: ComponentStoryEntry): string {
  if (story.isTokensBoard) {
    return 'import "@silan/ui/tokens/tokens.css";';
  }
  const symbols = story.name
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[A-Z][A-Za-z0-9_]*$/.test(s));
  const list = symbols.length > 0 ? symbols.join(", ") : story.name;
  return `import { ${list} } from "${story.importPath}";`;
}

function arePropsDirty(
  current: Record<string, unknown>,
  initial: Record<string, unknown>,
): boolean {
  const keys = Object.keys(initial);
  for (const key of keys) {
    if (current[key] !== initial[key]) return true;
  }
  return false;
}

function CatalogSidebarBody({
  selectedStoryId,
  filterText,
  onFilterTextChange,
  onSelect,
}: {
  selectedStoryId: string;
  filterText: string;
  onFilterTextChange: (next: string) => void;
  onSelect: (id: string) => void;
}) {
  const query = filterText.trim().toLowerCase();

  const grouped = useMemo(() => {
    return CATEGORY_ORDER.map((category: ComponentCategory) => {
      const meta = CATEGORY_META[category];
      const items = STORIES_BY_CATEGORY[category].filter((st) => {
        if (!query) return true;
        return (
          st.titleZh.toLowerCase().includes(query) ||
          st.name.toLowerCase().includes(query) ||
          st.id.toLowerCase().includes(query) ||
          meta.label.toLowerCase().includes(query) ||
          meta.shortEn.toLowerCase().includes(query) ||
          (st.keywords?.some((k) => k.toLowerCase().includes(query)) ?? false)
        );
      });
      return { category, meta, items };
    }).filter((g) => g.items.length > 0);
  }, [query]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="relative">
        <MagnifyingGlass
          size={14}
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-4"
        />
        <Input
          uiSize="sm"
          tone="field"
          value={filterText}
          onChange={(e) => onFilterTextChange(e.target.value)}
          placeholder={`筛选 ${ALL_STORIES.length} 组规范…`}
          aria-label="筛选组件目录"
          className="pl-8.5 pr-7"
        />
        {filterText && (
          <button
            type="button"
            aria-label="清空筛选"
            onClick={() => onFilterTextChange("")}
            className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded-control text-ink-4 hover:bg-hover hover:text-ink"
          >
            <X size={12} />
          </button>
        )}
      </div>

      <ScrollShadow className="min-h-0 flex-1 pr-1">
        {grouped.length === 0 ? (
          <p className="px-2 py-8 text-center text-ui text-ink-4">未匹配到组件</p>
        ) : (
          <div className="flex flex-col gap-5 pb-6">
            {grouped.map(({ category, meta, items }) => (
              <div key={category} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2 px-2.5 pb-0.5 text-meta text-ink-4">
                  <span className="truncate font-medium text-ink-3">{meta.label}</span>
                  <span className="shrink-0 font-mono text-micro font-normal tabular-nums text-ink-4">
                    {items.length}
                  </span>
                </div>
                <GlideMenu className="flex flex-col gap-0.5">
                  {items.map((st) => {
                    const active = st.id === selectedStoryId;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        data-menu-row
                        aria-current={active ? "page" : undefined}
                        title={`${st.titleZh} · ${st.name}`}
                        onClick={() => onSelect(st.id)}
                        className={cn(
                          "relative z-10 flex h-9 w-full items-center justify-between gap-2 rounded-row px-3 text-left transition-colors duration-fast",
                          active
                            ? "bg-accent-tint font-medium text-accent-ink before:absolute before:top-2 before:bottom-2 before:left-0 before:w-0.5 before:rounded-full before:bg-accent"
                            : "text-ink-2 hover:text-ink",
                        )}
                      >
                        <span className="truncate text-ui">{st.titleZh}</span>
                        {st.isTokensBoard && (
                          <span className="shrink-0 font-mono text-micro font-normal text-accent-ink">
                            CSS
                          </span>
                        )}
                      </button>
                    );
                  })}
                </GlideMenu>
              </div>
            ))}
          </div>
        )}
      </ScrollShadow>
    </div>
  );
}

function ControlFieldRow({
  storyId,
  spec,
  value,
  onChange,
}: {
  storyId: string;
  spec: StoryControlSpec;
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  if (spec.kind === "boolean") {
    return (
      <div className="flex items-center justify-between gap-3 py-2">
        <span className="text-ui text-ink-2">{spec.label}</span>
        <Switch checked={Boolean(value)} label={spec.label} onChange={(next) => onChange(next)} />
      </div>
    );
  }

  if (spec.kind === "select") {
    const strVal = String(value ?? spec.options[0]?.value ?? "");
    const useSegmented =
      spec.options.length <= 3 && spec.options.every((opt) => opt.label.length <= 8);
    return (
      <div className="flex flex-col gap-2 py-2">
        <span className="text-ui text-ink-2">{spec.label}</span>
        {useSegmented ? (
          <SegmentedControl
            options={spec.options.map((o) => o.value)}
            value={strVal}
            labels={Object.fromEntries(spec.options.map((o) => [o.value, o.label]))}
            onChange={(next) => onChange(next)}
            className="w-full"
          />
        ) : (
          <SelectField
            ariaLabel={spec.label}
            size="sm"
            tone="surface"
            value={strVal}
            options={spec.options}
            onValueChange={(next) => onChange(next)}
            className="w-full"
          />
        )}
      </div>
    );
  }

  if (spec.kind === "range") {
    const numVal = typeof value === "number" ? value : spec.min;
    return (
      <div className="flex flex-col gap-2 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui text-ink-2">{spec.label}</span>
          <span className="font-mono text-meta font-normal text-ink-3 tabular-nums">
            {numVal}
            {spec.unit ?? ""}
          </span>
        </div>
        <input
          type="range"
          min={spec.min}
          max={spec.max}
          step={spec.step ?? 1}
          value={numVal}
          aria-label={spec.label}
          onChange={(e) => onChange(Number(e.target.value))}
          className="silan-range w-full"
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 py-2">
      <label htmlFor={`ctrl-${storyId}-${spec.key}`} className="text-ui text-ink-2">
        {spec.label}
      </label>
      <Input
        id={`ctrl-${storyId}-${spec.key}`}
        uiSize="sm"
        tone="surface"
        value={String(value ?? "")}
        placeholder={spec.placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function ComponentLabPage({
  selectedStoryId,
  onSelectStory,
  dark,
  viewport,
  notify,
  onJumpToTab,
}: ComponentLabPageProps) {
  const story = useMemo(() => findStoryById(selectedStoryId), [selectedStoryId]);
  const [viewMode, setViewMode] = useState<LabViewMode>("playground");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("code");
  const [filterText, setFilterText] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [propsByStory, setPropsByStory] = useState<Record<string, Record<string, unknown>>>({});

  const activeProps = useMemo<Record<string, unknown>>(
    () => ({ ...story.initialProps, ...(propsByStory[story.id] ?? {}) }),
    [story, propsByStory],
  );
  const dirty = useMemo(
    () => arePropsDirty(activeProps, story.initialProps),
    [activeProps, story.initialProps],
  );

  const handlePropChange = (key: string, nextVal: unknown) => {
    setPropsByStory((prev) => ({
      ...prev,
      [story.id]: { ...(prev[story.id] ?? story.initialProps), [key]: nextVal },
    }));
  };

  const handleResetProps = () => {
    setPropsByStory((prev) => {
      const next = { ...prev };
      delete next[story.id];
      return next;
    });
    notify(`已重置「${story.titleZh}」全部属性至默认值`);
  };

  const renderCtx = useMemo<StoryRenderContext>(
    () => ({ dark, viewport, notify }),
    [dark, viewport, notify],
  );

  const importCode = useMemo(() => buildImportStatement(story), [story]);
  const generatedCode = useMemo(() => story.buildCode(activeProps), [story, activeProps]);
  const matrixCells = useMemo(
    () => (!story.isTokensBoard && viewMode === "matrix" ? story.renderMatrix(renderCtx) : []),
    [viewMode, story, renderCtx],
  );

  const catMeta = CATEGORY_META[story.category];

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-6 lg:flex-row lg:items-start lg:gap-8">
      {/* Mobile Catalog Trigger (< 1024px) */}
      <div className="flex items-center justify-between gap-3 border-b border-line-soft pb-3 lg:hidden">
        <Button size="sm" variant="secondary" onClick={() => setDrawerOpen(true)}>
          <List size={15} />
          <span>11 组目录 ({ALL_STORIES.length})</span>
        </Button>
        <div className="flex min-w-0 items-center gap-2 text-meta text-ink-2">
          <Badge tone="accent" pill>{catMeta.label}</Badge>
          <span className="truncate font-medium text-ink">{story.titleZh}</span>
        </div>
      </div>

      {/* Mobile Catalog OverlaySheet */}
      <OverlaySheet
        open={drawerOpen}
        side="left"
        label="组件目录导航"
        onClose={() => setDrawerOpen(false)}
      >
        <div className="mat-sheet flex h-full w-80 max-w-full flex-col gap-3 rounded-sheet p-4">
          <div className="flex items-center justify-between border-b border-line-soft pb-3">
            <div className="flex items-center gap-2">
              <span className="text-subhead font-heading text-ink">11 组目录</span>
              <Badge tone="neutral" mono>{ALL_STORIES.length}</Badge>
            </div>
            <IconButton size="xs" aria-label="关闭组件目录" onClick={() => setDrawerOpen(false)}>
              <X size={15} />
            </IconButton>
          </div>
          <CatalogSidebarBody
            selectedStoryId={story.id}
            filterText={filterText}
            onFilterTextChange={setFilterText}
            onSelect={(id) => {
              onSelectStory(id);
              setDrawerOpen(false);
            }}
          />
        </div>
      </OverlaySheet>

      {/* Borderless Editorial 11-Group Sidebar (>= 1024px) */}
      <aside
        aria-label="组件目录"
        className="hidden w-68 shrink-0 flex-col border-r border-line-soft pr-5 lg:sticky lg:top-20 lg:flex lg:max-h-[calc(100%-1rem)]"
        style={{ maxHeight: "760px" }}
      >
        <CatalogSidebarBody
          selectedStoryId={story.id}
          filterText={filterText}
          onFilterTextChange={setFilterText}
          onSelect={onSelectStory}
        />
      </aside>

      {/* Open, De-Boxed Craft Workspace */}
      <div className="flex min-w-0 flex-1 flex-col gap-7 pb-10">
        {/* Borderless Editorial Header — direct on canvas with single bottom hairline */}
        <header className="flex flex-col gap-4 border-b border-line-soft pb-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <Badge tone="accent" pill>{catMeta.label}</Badge>
                <span className="font-mono text-meta font-normal text-ink-4">
                  {story.importPath}
                </span>
              </div>
              <h1 className="font-display text-heading font-heading leading-heading tracking-heading text-ink">
                {story.titleZh}
              </h1>
              <p className="max-w-3xl text-base leading-prose text-ink-2">
                {story.summary}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!story.isTokensBoard && (
                <SegmentedControl
                  options={["playground", "matrix"] as const}
                  value={viewMode}
                  labels={{ playground: "单组件游乐场", matrix: "8 联状态矩阵墙" }}
                  onChange={setViewMode}
                />
              )}
              {onJumpToTab && (
                <Button size="sm" variant="quiet" onClick={() => onJumpToTab("flows")}>
                  前往实景体验
                </Button>
              )}
            </div>
          </div>

          {/* Clean Borderless-Feel Import Strip (No Box-Inside-Box) */}
          <div className="flex min-w-0 items-center justify-between gap-3 rounded-row bg-canvas px-3.5 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-x-auto [scrollbar-width:none]">
              <span className="shrink-0 text-meta text-ink-4">导入</span>
              <code className="min-w-0 whitespace-nowrap font-mono text-meta font-normal text-ink">
                {importCode}
              </code>
            </div>
            <CopyButton
              text={importCode}
              size="xs"
              ariaLabel="复制导入语句"
              onCopied={(ok) => notify(ok ? "已复制导入语句" : "复制失败")}
            />
          </div>
        </header>

        {story.isTokensBoard ? (
          viewport === "mobile" ? (
            <div className="studio-mobile-bezel mx-auto">
              <div className="flex items-center justify-between border-b border-line-soft bg-canvas px-4 py-2 text-meta text-ink-4">
                <span className="font-mono font-normal">390px · Design Tokens</span>
                <span>Silan Mobile</span>
              </div>
              <div className="p-4">
                <DesignTokensBoard dark={dark} notify={notify} />
              </div>
            </div>
          ) : (
            <DesignTokensBoard dark={dark} notify={notify} />
          )
        ) : viewMode === "playground" ? (
          <>
            {/* Spacious Interactive Stage + Open Live Props Rail */}
            <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_308px] xl:gap-8">
              <section
                aria-label="组件交互画布"
                className="studio-stage-grid flex min-h-72 min-w-0 flex-col justify-center rounded-drawer p-7 ring-1 ring-inset ring-line-soft md:p-10"
              >
                {viewport === "mobile" ? (
                  <div className="studio-mobile-bezel mx-auto">
                    <div className="flex items-center justify-between border-b border-line-soft bg-canvas px-4 py-2 text-meta text-ink-4">
                      <span className="font-mono font-normal">390px · 窄屏压力视口</span>
                      <span>Silan Mobile</span>
                    </div>
                    <div key={story.id} className="p-4">
                      {story.renderPreview(activeProps, renderCtx)}
                    </div>
                  </div>
                ) : (
                  <div key={story.id} className="w-full min-w-0">
                    {story.renderPreview(activeProps, renderCtx)}
                  </div>
                )}
              </section>

              <aside
                aria-label="实时属性调控"
                className="flex flex-col xl:border-l xl:border-line-soft xl:pl-6"
              >
                <div className="mb-3 flex items-center justify-between gap-2 border-b border-line-soft pb-3">
                  <div className="flex items-center gap-2 text-ui font-heading text-ink">
                    <SlidersHorizontal size={15} className="text-accent-ink" />
                    <span>实时属性调控</span>
                  </div>
                  <Button
                    size="xs"
                    variant="quiet"
                    disabled={!dirty}
                    onClick={handleResetProps}
                  >
                    <ArrowCounterClockwise size={12.5} />
                    <span>重置默认</span>
                  </Button>
                </div>

                <div className="flex flex-col divide-y divide-line-soft">
                  {story.controls.map((spec) => (
                    <ControlFieldRow
                      key={`${story.id}-${spec.key}`}
                      storyId={story.id}
                      spec={spec}
                      value={activeProps[spec.key]}
                      onChange={(val) => handlePropChange(spec.key, val)}
                    />
                  ))}
                </div>
              </aside>
            </div>

            {/* De-Boxed Code & TypeScript API Inspector */}
            <section className="flex flex-col gap-3 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-soft pb-3">
                <SegmentedControl
                  options={["code", "api"] as const}
                  value={inspectorTab}
                  labels={{ code: "TSX 代码示例", api: "TypeScript API 属性表" }}
                  onChange={setInspectorTab}
                />
                {inspectorTab === "code" && (
                  <CopyButton
                    text={generatedCode}
                    label="复制 TSX"
                    copiedLabel="已复制"
                    onCopied={(ok) => notify(ok ? "已复制 TSX 代码示例" : "复制失败")}
                  />
                )}
              </div>

              {inspectorTab === "code" ? (
                <div className="rounded-card bg-canvas p-5">
                  <div className="mb-2 flex items-center gap-1.5 text-meta text-ink-4">
                    <Code size={13.5} />
                    <span>随右侧属性调控实时更新 · IBM Plex Mono 400</span>
                  </div>
                  <pre className="studio-code-pre overflow-x-auto whitespace-pre text-ink">
                    <code>{generatedCode}</code>
                  </pre>
                </div>
              ) : (
                <ScrollShadow orientation="horizontal" className="w-full">
                  <table className="w-full min-w-[540px] border-collapse text-left text-ui">
                    <thead>
                      <tr className="border-b border-line text-meta text-ink-4">
                        <th className="py-3 pr-4 font-medium">属性名</th>
                        <th className="py-3 pr-4 font-medium">TypeScript 类型</th>
                        <th className="py-3 pr-4 font-medium">默认值</th>
                        <th className="py-3 font-medium">说明</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-soft">
                      {story.api.map((row) => (
                        <tr key={row.name} className="align-top">
                          <td className="py-3 pr-4 font-mono text-meta font-normal text-accent-ink">
                            {row.name}
                          </td>
                          <td className="py-3 pr-4 font-mono text-meta font-normal text-ink-2">
                            {row.type}
                          </td>
                          <td className="py-3 pr-4 font-mono text-meta font-normal text-ink-3">
                            {row.defaultValue}
                          </td>
                          <td className="py-3 text-ui leading-prose text-ink-2">
                            {row.description}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollShadow>
              )}
            </section>
          </>
        ) : (
          /* 8-Cell State Matrix Wall */
          <section aria-label="8 联状态矩阵墙" className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-ui text-ink-3">
              <span>
                同屏对照默认、悬停、聚焦、禁用、加载、异常、长中文高密度与 390px 窄屏压力态
              </span>
              <Badge tone="neutral" mono>8 / 8 状态</Badge>
            </div>
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              {matrixCells.map((cell, idx) => (
                <article
                  key={`${story.id}-${cell.id}`}
                  className="flex min-w-0 flex-col gap-2.5"
                >
                  <header className="flex items-center justify-between gap-2 px-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-mono text-meta font-normal text-ink-4 tabular-nums">
                        0{idx + 1}
                      </span>
                      <span className="truncate text-ui font-medium text-ink">{cell.label}</span>
                    </div>
                    {cell.hint && (
                      <Badge tone={cell.narrow ? "accent" : "neutral"} mono>
                        {cell.hint}
                      </Badge>
                    )}
                  </header>
                  <div className="studio-stage-grid flex min-h-36 flex-1 items-center rounded-card p-6 ring-1 ring-inset ring-line-soft">
                    {cell.narrow ? (
                      <div className="studio-mobile-bezel mx-auto p-3.5">{cell.node}</div>
                    ) : (
                      <div className="w-full min-w-0">{cell.node}</div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
