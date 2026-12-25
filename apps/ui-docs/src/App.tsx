import "@silan/ui/foundation/tokens.css";
import { SilanLogo } from "@silan/ui/brand";
import {
  Badge,
  Button,
  Icon,
  Input,
  ListRow,
  SegmentedControl,
  Tooltip,
} from "@silan/ui/components";
import type { MotionMode, ThemeMode } from "@silan/ui/foundation";
import { cx } from "@silan/ui/foundation";
import manifest from "@studio/ui-manifest";
import type { ComponentType } from "react";
import { useEffect, useMemo, useState } from "react";
import { PatternsLab, type SourceIconPreviewMode } from "./PatternsLab.tsx";
import styles from "./Studio.module.css";

interface ManifestProp {
  name: string;
  type: string;
  required: boolean;
}

interface ManifestExample {
  name: string;
  file: string;
  exportName: string;
}

interface ManifestComponent {
  id: string;
  name: string;
  layer: string;
  entry: string;
  barrel: string;
  exportName: string;
  props: ManifestProp[];
  slots: string[];
  examples: ManifestExample[];
}

type ViewportMode = "desktop" | "tablet" | "mobile";
type ViewSelection = "all" | "tokens" | "layer:ai" | "layer:patterns" | string;
type ExampleModule = Record<string, ComponentType | undefined>;

const LAYER_LABELS: Readonly<Record<string, string>> = {
  brand: "品牌标识",
  components: "阶段 2 · 基础组件",
  ai: "阶段 3 · 智能体原生组件",
  patterns: "阶段 4 · 跨组件交互模式",
};

const rawExampleModules = import.meta.glob<ExampleModule>(
  "../../../packages/ui/src/**/*.examples.tsx",
  { eager: true },
);

const exampleModuleByRepoPath = new Map<string, ExampleModule>();
for (const [globPath, mod] of Object.entries(rawExampleModules)) {
  const normalized = globPath.replace(/^(?:\.\.\/)+/, "");
  exampleModuleByRepoPath.set(normalized, mod);
}

const manifestComponents = manifest.components as readonly ManifestComponent[];
const manifestTokens = manifest.tokens as readonly string[];

function readInitialQuery(): {
  preview: boolean;
  theme: ThemeMode;
  motion: MotionMode;
  srcMode: SourceIconPreviewMode;
  viewport: ViewportMode;
  selected: ViewSelection;
  query: string;
} {
  const params = new URLSearchParams(document.location.search);
  const preview = params.get("preview") === "1";
  const rawTheme = params.get("theme");
  const rawMotion = params.get("motion");
  const rawSrc = params.get("src");
  const rawVp = params.get("vp");
  return {
    preview,
    theme: rawTheme === "dark" ? "dark" : "light",
    motion: rawMotion === "reduced" ? "reduced" : "full",
    srcMode: rawSrc === "silent" ? "silent" : "cached",
    viewport: rawVp === "mobile" || rawVp === "tablet" ? rawVp : "desktop",
    selected: params.get("selected") ?? "all",
    query: params.get("q") ?? "",
  };
}

function ComponentSpecimen({
  component,
  compact,
  onInspect,
}: {
  component: ManifestComponent;
  compact: boolean;
  onInspect?: () => void;
}) {
  return (
    <section className={styles.card} aria-label={component.name}>
      <div className={styles.cardHead}>
        <div className={styles.cardTitleRow}>
          <h2 className={styles.cardTitle}>{component.name}</h2>
          <Badge variant="outline">{LAYER_LABELS[component.layer] ?? component.layer}</Badge>
          {component.slots.length > 0 ? (
            <Badge variant="soft" tone="neutral" radius="tag">
              插槽 {component.slots.length}
            </Badge>
          ) : null}
        </div>
        <div className={styles.cardTitleRow}>
          <span className={styles.mono}>{component.entry}</span>
          {compact && onInspect ? (
            <Button size="sm" variant="ghost" onClick={onInspect}>
              查看 API
            </Button>
          ) : null}
        </div>
      </div>

      <div className={styles.examplesGrid}>
        {component.examples.map((ex) => {
          const mod = exampleModuleByRepoPath.get(ex.file);
          const ExampleComp = mod?.[ex.exportName];
          return (
            <div key={`${ex.file}#${ex.exportName}`} className={styles.exampleBlock}>
              <div className={styles.exampleTitle}>{ex.name}</div>
              <div className={styles.exampleCanvas}>
                {ExampleComp ? <ExampleComp /> : <span className={styles.mono}>示例未找到：{ex.file}</span>}
              </div>
            </div>
          );
        })}
      </div>

      {!compact ? (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>属性 / 插槽</th>
                <th>类型</th>
                <th>是否必填</th>
                <th>角色</th>
              </tr>
            </thead>
            <tbody>
              {component.props.length === 0 ? (
                <tr>
                  <td colSpan={4} className={styles.mono}>
                    组合组件 — 请查看子部件属性定义（{component.entry}）
                  </td>
                </tr>
              ) : (
                component.props.map((prop) => (
                  <tr key={prop.name}>
                    <td className={styles.mono}>{prop.name}</td>
                    <td className={styles.mono}>{prop.type}</td>
                    <td>{prop.required ? "必填" : "可选"}</td>
                    <td>
                      {component.slots.includes(prop.name) ? (
                        <Badge variant="soft" tone="accent" radius="tag">
                          插槽
                        </Badge>
                      ) : (
                        <span className={styles.mono}>属性</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function StageContent({
  selected,
  activeComponent,
  filteredComponents,
  filteredTokens,
  sourceIconMode,
  canDockRight,
  onSourceIconModeChange,
  onInspectComponent,
}: {
  selected: ViewSelection;
  activeComponent: ManifestComponent | null;
  filteredComponents: readonly ManifestComponent[];
  filteredTokens: readonly string[];
  sourceIconMode: SourceIconPreviewMode;
  canDockRight: boolean;
  onSourceIconModeChange: (mode: SourceIconPreviewMode) => void;
  onInspectComponent?: (id: string) => void;
}) {
  if (selected === "tokens") {
    return (
      <section className={styles.card} aria-label="语义变量清单">
        <div className={styles.cardHead}>
          <div className={styles.cardTitleRow}>
            <h1 className={styles.cardTitle}>语义变量清单</h1>
            <Badge variant="outline">
              {filteredTokens.length} / {manifestTokens.length}
            </Badge>
          </div>
          <span className={styles.mono}>packages/ui/src/foundation/tokens.css</span>
        </div>
        <div className={styles.tokenGrid}>
          {filteredTokens.map((token) => (
            <div key={token} className={styles.tokenRow}>
              {token.startsWith("--color-") ? (
                <span
                  className={styles.swatch}
                  style={{ backgroundColor: `var(${token})` }}
                  aria-hidden="true"
                />
              ) : null}
              <span className={styles.tokenName}>{token}</span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (activeComponent) {
    return <ComponentSpecimen component={activeComponent} compact={false} />;
  }

  const isAiLayerView = selected === "layer:ai";
  const isPatternsLayerView = selected === "layer:patterns";
  const visibleComponents = isAiLayerView
    ? filteredComponents.filter((c) => c.layer === "ai")
    : isPatternsLayerView
      ? filteredComponents.filter((c) => c.layer === "patterns")
      : filteredComponents;

  return (
    <>
      <section className={styles.hero}>
        <div className={styles.heroKicker}>
          Silan 设计系统 · 机器清单 v{manifest.schemaVersion}
        </div>
        <h1 className={styles.heroTitle}>
          {isPatternsLayerView
            ? "阶段 4 跨组件交互模式工作台"
            : isAiLayerView
              ? "阶段 3 智能体原生组件工作台"
              : "基础组件、智能体组件与跨组件模式工作台"}
        </h1>
        <p className={styles.heroDesc}>
          {isPatternsLayerView
            ? "完整落地共写交接与三方冲突、托付生命周期与四分控制、离页续跑与右侧停靠预留、跨设备接续与单机撤权 4 大交互模式；纯属性与插槽组合、零网络与存储副作用、零模型运行费用打扰。"
            : isAiLayerView
              ? "覆盖对话流、无框思考时间轴、指令栏、诚实回执与金字塔汇报、四级审批卡、等宽一体实时状态栏、原件引用与诚实接管条；零业务状态、零网络请求、零模型运行费用打扰。"
              : "纯白画布与冷润矿物中性阶梯、唯一单焦点霁青蓝、严格同心圆角、纯实底阴影与暗态 0.5px 顶高光。零业务状态、零网络请求，直接由机器清单驱动发现。"}
        </p>
        <div className={styles.metaStrip}>
          <span className={styles.metaItem}>纯实底零假毛玻璃</span>
          <span className={styles.metaItem}>16px @ 1.50px 光学线宽</span>
          <span className={styles.metaItem}>桌面 32px / 移动 ≥ 44px 热区</span>
          <span className={cx(styles.metaItem, styles.mono)}>
            品牌资产 {manifest.assets.length} · 语义变量 {manifestTokens.length} · 组件 {manifestComponents.length}
          </span>
        </div>
      </section>

      {isPatternsLayerView ? (
        <PatternsLab
          sourceIconMode={sourceIconMode}
          canDockRight={canDockRight}
          onSourceIconModeChange={onSourceIconModeChange}
        />
      ) : null}

      <div className={styles.sectionList}>
        {visibleComponents.map((comp) => (
          <ComponentSpecimen
            key={comp.id}
            component={comp}
            compact
            onInspect={onInspectComponent ? () => onInspectComponent(comp.id) : undefined}
          />
        ))}
      </div>
    </>
  );
}

export function App() {
  const initial = useMemo(() => readInitialQuery(), []);
  const [theme, setTheme] = useState<ThemeMode>(initial.theme);
  const [motion, setMotion] = useState<MotionMode>(initial.motion);
  const [sourceIconMode, setSourceIconMode] = useState<SourceIconPreviewMode>(initial.srcMode);
  const [viewport, setViewport] = useState<ViewportMode>(initial.viewport);
  const [selected, setSelected] = useState<ViewSelection>(initial.selected);
  const [query, setQuery] = useState(initial.query);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.setAttribute("data-motion", motion);
  }, [theme, motion]);

  const filteredComponents = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return manifestComponents;
    return manifestComponents.filter(
      (c) => c.name.toLowerCase().includes(q) || c.layer.toLowerCase().includes(q),
    );
  }, [query]);

  const filteredTokens = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return manifestTokens;
    return manifestTokens.filter((t) => t.toLowerCase().includes(q));
  }, [query]);

  const layers = useMemo(() => {
    const order = ["brand", "components", "ai", "patterns"];
    const present = new Set(filteredComponents.map((c) => c.layer));
    return order.filter((layer) => present.has(layer));
  }, [filteredComponents]);

  const activeComponent = useMemo(
    () => manifestComponents.find((c) => c.id === selected) ?? null,
    [selected],
  );

  if (initial.preview) {
    return (
      <Tooltip.Provider delay={450} timeout={300}>
        <div className={styles.previewShell} data-theme={theme} data-motion={motion}>
          <StageContent
            selected={selected}
            activeComponent={activeComponent}
            filteredComponents={filteredComponents}
            filteredTokens={filteredTokens}
            sourceIconMode={sourceIconMode}
            canDockRight={viewport === "desktop"}
            onSourceIconModeChange={setSourceIconMode}
            onInspectComponent={(id) => setSelected(id)}
          />
        </div>
      </Tooltip.Provider>
    );
  }

  const previewSrc = `?preview=1&theme=${encodeURIComponent(theme)}&motion=${encodeURIComponent(motion)}&src=${encodeURIComponent(sourceIconMode)}&vp=${encodeURIComponent(viewport)}&selected=${encodeURIComponent(selected)}&q=${encodeURIComponent(query)}`;

  return (
    <Tooltip.Provider delay={450} timeout={300}>
      <div className={styles.shell} data-theme={theme} data-motion={motion}>
        <header className={styles.topbar}>
          <div className={styles.brand}>
            <SilanLogo variant="cobalt" size={22} decorative />
            <span className={styles.brandName}>Silan</span>
            <span className={styles.brandSep}>/</span>
            <span className={styles.brandSub}>UI Studio</span>
            <Badge variant="outline">
              {manifestComponents.length} 组件 · {manifestTokens.length} 语义变量
            </Badge>
          </div>

          <div className={styles.controls}>
            <div className={styles.ctrlGroup}>
              <span className={styles.ctrlLabel}>外观</span>
              <SegmentedControl
                variant="recessed"
                size="sm"
                aria-label="切换明暗主题"
                value={theme}
                onValueChange={(next) => setTheme(next as ThemeMode)}
              >
                <SegmentedControl.Item value="light">浅色</SegmentedControl.Item>
                <SegmentedControl.Item value="dark">深色</SegmentedControl.Item>
              </SegmentedControl>
            </div>

            <div className={styles.ctrlGroup}>
              <span className={styles.ctrlLabel}>动效</span>
              <SegmentedControl
                variant="recessed"
                size="sm"
                aria-label="切换减弱动态效果"
                value={motion}
                onValueChange={(next) => setMotion(next as MotionMode)}
              >
                <SegmentedControl.Item value="full">完整</SegmentedControl.Item>
                <SegmentedControl.Item value="reduced">减弱</SegmentedControl.Item>
              </SegmentedControl>
            </div>

            <div className={styles.ctrlGroup}>
              <span className={styles.ctrlLabel}>视口</span>
              <SegmentedControl
                variant="recessed"
                size="sm"
                aria-label="切换预览视口宽度"
                value={viewport}
                onValueChange={(next) => setViewport(next as ViewportMode)}
              >
                <SegmentedControl.Item value="desktop">1280</SegmentedControl.Item>
                <SegmentedControl.Item value="tablet">728</SegmentedControl.Item>
                <SegmentedControl.Item value="mobile">390</SegmentedControl.Item>
              </SegmentedControl>
            </div>
          </div>
        </header>

        <nav className={styles.mobileNav} aria-label="移动端视图切换">
          <Button
            size="sm"
            variant={selected === "all" ? "primary" : "secondary"}
            onClick={() => setSelected("all")}
          >
            全部组件
          </Button>
          <Button
            size="sm"
            variant={selected === "layer:ai" ? "primary" : "secondary"}
            onClick={() => setSelected("layer:ai")}
          >
            智能体原生组件 ({manifestComponents.filter((c) => c.layer === "ai").length})
          </Button>
          <Button
            size="sm"
            variant={selected === "layer:patterns" ? "primary" : "secondary"}
            onClick={() => setSelected("layer:patterns")}
          >
            跨组件模式 ({manifestComponents.filter((c) => c.layer === "patterns").length})
          </Button>
          <Button
            size="sm"
            variant={selected === "tokens" ? "primary" : "secondary"}
            onClick={() => setSelected("tokens")}
          >
            语义变量 ({manifestTokens.length})
          </Button>
          {manifestComponents.map((comp) => (
            <Button
              key={comp.id}
              size="sm"
              variant={selected === comp.id ? "primary" : "ghost"}
              onClick={() => setSelected(comp.id)}
            >
              {comp.name}
            </Button>
          ))}
        </nav>

        <div className={styles.body}>
          <aside className={styles.sidebar} aria-label="组件目录导航">
            <Input
              variant="subtle"
              size="sm"
              aria-label="筛选组件或语义变量"
              leading={<Icon name="search" size="xs" />}
              clearable
              value={query}
              onValueChange={setQuery}
              placeholder="筛选组件或语义变量…"
            />

            <div className={styles.navSection}>
              <div className={styles.navHeading}>总览</div>
              <ListRow
                density="compact"
                current={selected === "all"}
                actionLabel="查看全部组件"
                onSelect={() => setSelected("all")}
                leading={<Icon name="grid" size="sm" />}
                meta={String(manifestComponents.length)}
              >
                <ListRow.Content>
                  <ListRow.Title>全部组件总览</ListRow.Title>
                </ListRow.Content>
              </ListRow>
              <ListRow
                density="compact"
                current={selected === "layer:ai"}
                actionLabel="查看智能体原生组件"
                onSelect={() => setSelected("layer:ai")}
                leading={<Icon name="layers" size="sm" />}
                meta={String(manifestComponents.filter((c) => c.layer === "ai").length)}
              >
                <ListRow.Content>
                  <ListRow.Title>智能体原生组件</ListRow.Title>
                </ListRow.Content>
              </ListRow>
              <ListRow
                density="compact"
                current={selected === "layer:patterns"}
                actionLabel="查看跨组件交互模式"
                onSelect={() => setSelected("layer:patterns")}
                leading={<Icon name="git-compare" size="sm" />}
                meta={String(manifestComponents.filter((c) => c.layer === "patterns").length)}
              >
                <ListRow.Content>
                  <ListRow.Title>跨组件交互模式</ListRow.Title>
                </ListRow.Content>
              </ListRow>
              <ListRow
                density="compact"
                current={selected === "tokens"}
                actionLabel="查看设计基础语义变量"
                onSelect={() => setSelected("tokens")}
                leading={<Icon name="sliders" size="sm" />}
                meta={String(manifestTokens.length)}
              >
                <ListRow.Content>
                  <ListRow.Title>语义变量清单</ListRow.Title>
                </ListRow.Content>
              </ListRow>
            </div>

            {layers.map((layer) => (
              <div key={layer} className={styles.navSection}>
                <div className={styles.navHeading}>{LAYER_LABELS[layer] ?? layer}</div>
                {filteredComponents
                  .filter((c) => c.layer === layer)
                  .map((comp) => (
                    <ListRow
                      key={comp.id}
                      density="compact"
                      current={selected === comp.id}
                      actionLabel={`查看 ${comp.name}`}
                      onSelect={() => setSelected(comp.id)}
                      meta={String(comp.examples.length)}
                    >
                      <ListRow.Content>
                        <ListRow.Title>{comp.name}</ListRow.Title>
                      </ListRow.Content>
                    </ListRow>
                  ))}
              </div>
            ))}
          </aside>

          <main className={styles.main}>
            {viewport === "desktop" ? (
              <div className={styles.stage}>
                <StageContent
                  selected={selected}
                  activeComponent={activeComponent}
                  filteredComponents={filteredComponents}
                  filteredTokens={filteredTokens}
                  sourceIconMode={sourceIconMode}
                  canDockRight
                  onSourceIconModeChange={setSourceIconMode}
                  onInspectComponent={(id) => setSelected(id)}
                />
              </div>
            ) : (
              <div
                className={cx(
                  styles.viewportFrameWrap,
                  viewport === "tablet" ? styles.frameTablet : styles.frameMobile,
                )}
              >
                <div className={styles.viewportRuler}>
                  <span className={styles.mono}>
                    {viewport === "tablet"
                      ? "728px · 平板独立视口（真实 @media 媒体查询）"
                      : "390px · 移动独立视口（真实 max-width: 599px 底抽屉与 ≥ 44px 热区）"}
                  </span>
                </div>
                <iframe
                  title={viewport === "tablet" ? "728px 平板视口预览" : "390px 移动视口预览"}
                  src={previewSrc}
                  className={styles.viewportFrame}
                />
              </div>
            )}
          </main>
        </div>
      </div>
    </Tooltip.Provider>
  );
}
