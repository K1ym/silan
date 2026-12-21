import { useCallback, useEffect, useMemo, useState } from "react";
import { Toaster, toast } from "sonner";
import { SilanMotionProvider } from "@silan/ui/motion";
import {
  CATEGORY_META,
  DEFAULT_TOKEN_TUNE,
  buildTokenCssVars,
  isTokenTuneDirty,
  type StudioTab,
  type StudioViewport,
  type TokenTuneState,
} from "./lib/studioTypes";
import { StudioHeader } from "./components/StudioHeader";
import { StudioCommandSearch, type StudioSearchTarget } from "./components/StudioCommandSearch";
import { TokenCraftTuner } from "./components/TokenCraftTuner";
import { OverviewWelcome } from "./components/OverviewWelcome";
import { ComponentLabPage } from "./components/ComponentLabPage";
import { ALL_STORIES } from "./stories/allStories";
import { UxFlowsPage, type UxJourneyId } from "./flows/UxFlowsPage";
import { OssAdoptLabPage, type OssExperimentId } from "./experiments/OssAdoptLabPage";

const JOURNEY_SEARCH_META: readonly { id: UxJourneyId; label: string; subtitle: string; keywords: readonly string[] }[] = [
  { id: "today", label: "01 · 早晨打开 Today", subtitle: "日历回溯、随手记、挂载空间推荐与个人 Wiki 安静回执撤销", keywords: ["today", "日历", "随手记", "wiki", "跟进"] },
  { id: "s2", label: "02 · 完整 S2 执行与打断", subtitle: "升级版 Reasoning 流式思考、ChainOfThought 多步链路、软插话与 2PC 待确认", keywords: ["s2", "reasoning", "chain", "steering", "插话", "待确认", "diff", "执行"] },
  { id: "note", label: "03 · 动态笔记共编与冲突", subtitle: "斜杠菜单、真表格、划词浮栏、纸边边注与共享修订冲突卡", keywords: ["动态笔记", "斜杠", "表格", "边注", "冲突"] },
  { id: "privacy", label: "04 · 隐私边界与彻底遗忘", subtitle: "误贴密钥拦截脱敏、信任单元边界与彻底遗忘诚实空态", keywords: ["隐私", "密钥", "遗忘", "信任单元", "安全"] },
  { id: "mobile", label: "05 · 移动端 390px 单手实操", subtitle: "390px 抽屉导航、托盘待确认、引用展开与单手输入体验", keywords: ["390px", "移动端", "单手", "抽屉"] },
];

const EXPERIMENT_SEARCH_META: readonly { id: OssExperimentId; label: string; subtitle: string; keywords: readonly string[] }[] = [
  { id: "totem-avatar", label: "AgentTotem vs MIT open-bot-avatar", subtitle: "瓷石图腾与指针追视活态头像并排质感对比", keywords: ["avatar", "totem", "图腾", "open-bot-avatar"] },
  { id: "thinking-cadence", label: "ThinkingState vs MIT affectUI 计时条", subtitle: "思考态折叠与实时毫秒计时吞吐节奏并排对比", keywords: ["thinking", "affectui", "计时", "思考"] },
  { id: "scroll-spring", label: "静态容器 vs ScrollShadow + 弹簧动效", subtitle: "边缘柔光渐隐与 Motion 弹簧校准弹层对比", keywords: ["scroll", "spring", "scrollshadow", "弹簧", "动效"] },
];

export function App() {
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof document === "undefined") return false;
    return document.documentElement.classList.contains("dark");
  });
  const [activeTab, setActiveTab] = useState<StudioTab>("craft");
  const [viewport, setViewport] = useState<StudioViewport>("desktop");
  const [selectedStoryId, setSelectedStoryId] = useState<string>(() => ALL_STORIES[0]?.id ?? "design-tokens");
  const [activeJourney, setActiveJourney] = useState<UxJourneyId>("today");
  const [activeExperiment, setActiveExperiment] = useState<OssExperimentId>("totem-avatar");
  const [searchOpen, setSearchOpen] = useState(false);
  const [tunerOpen, setTunerOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(true);
  const [tokenTune, setTokenTune] = useState<TokenTuneState>(DEFAULT_TOKEN_TUNE);

  const notify = useCallback((msg: string) => {
    toast(msg);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", dark);
    try {
      localStorage.setItem("silan-ui-docs-theme", dark ? "dark" : "light");
    } catch {
      // Ignore storage failures in restricted contexts
    }
  }, [dark]);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-studio-density", tokenTune.density);
    if (tokenTune.reducedMotion) {
      root.setAttribute("data-reduced-motion", "true");
    } else {
      root.removeAttribute("data-reduced-motion");
    }

    const vars = buildTokenCssVars(tokenTune, dark);
    const appliedKeys = Object.keys(vars);
    for (const [k, v] of Object.entries(vars)) {
      root.style.setProperty(k, v);
    }
    return () => {
      for (const k of appliedKeys) {
        root.style.removeProperty(k);
      }
    };
  }, [tokenTune, dark]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const searchTargets = useMemo<StudioSearchTarget[]>(() => {
    const items: StudioSearchTarget[] = [
      {
        id: "act-theme",
        group: "工作台操作",
        label: dark ? "切换至浅色瓷白模式" : "切换至深色曜石模式",
        subtitle: "Porcelain #FFFFFF / Obsidian #0E0E0F",
        keywords: ["theme", "dark", "light", "明暗"],
        onSelect: () => setDark((v) => !v),
      },
      {
        id: "act-viewport",
        group: "工作台操作",
        label: viewport === "desktop" ? "切换 390px 窄屏压力视口" : "切回 1280px 桌面视口",
        subtitle: "实时检验移动端单手触达与换行",
        keywords: ["mobile", "390px", "viewport", "桌面"],
        onSelect: () => setViewport((v) => (v === "desktop" ? "mobile" : "desktop")),
      },
      {
        id: "act-tuner",
        group: "工作台操作",
        label: tunerOpen ? "收起 7 旋钮 Token 调音台" : "打开 7 旋钮 Token 调音台",
        subtitle: "圆角、边框对比度、灰阶、钴蓝明度、行高、阴影与密度",
        keywords: ["token", "tuner", "调音台", "css", "diff"],
        onSelect: () => setTunerOpen((v) => !v),
      },
    ];

    for (const st of ALL_STORIES) {
      const cat = CATEGORY_META[st.category];
      items.push({
        id: `story-${st.id}`,
        group: "组件",
        label: `${st.titleZh} (${st.name})`,
        subtitle: `${cat.label} · ${st.importPath} · ${st.summary}`,
        keywords: [
          ...(st.keywords ?? []),
          st.category,
          cat.label,
          cat.shortEn,
          st.name,
          st.titleZh,
        ],
        onSelect: () => {
          setSelectedStoryId(st.id);
          setActiveTab("craft");
        },
      });
    }

    for (const j of JOURNEY_SEARCH_META) {
      items.push({
        id: `journey-${j.id}`,
        group: "交互体验",
        label: j.label,
        subtitle: j.subtitle,
        keywords: j.keywords,
        onSelect: () => {
          setActiveJourney(j.id);
          setActiveTab("flows");
        },
      });
    }

    for (const exp of EXPERIMENT_SEARCH_META) {
      items.push({
        id: `exp-${exp.id}`,
        group: "开源试验",
        label: exp.label,
        subtitle: exp.subtitle,
        keywords: exp.keywords,
        onSelect: () => {
          setActiveExperiment(exp.id);
          setActiveTab("lab");
        },
      });
    }

    return items;
  }, [dark, viewport, tunerOpen]);

  const tunerDirty = isTokenTuneDirty(tokenTune);

  return (
    <SilanMotionProvider>
      <div className="flex min-h-full flex-col bg-page text-ink">
        <StudioHeader
          activeTab={activeTab}
          onTabChange={setActiveTab}
          dark={dark}
          onToggleDark={() => setDark((v) => !v)}
          viewport={viewport}
          onViewportChange={setViewport}
          tunerOpen={tunerOpen}
          tunerDirty={tunerDirty}
          onToggleTuner={() => setTunerOpen((v) => !v)}
          onOpenSearch={() => setSearchOpen(true)}
        />

        <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col px-4 py-4 md:px-6 md:py-5">
          {activeTab === "craft" && welcomeOpen && (
            <div className="mb-4">
              <OverviewWelcome
                totalStories={ALL_STORIES.length}
                onJumpStory={(id) => {
                  setSelectedStoryId(id);
                  setWelcomeOpen(false);
                }}
                onJumpTab={(tab) => setActiveTab(tab)}
              />
            </div>
          )}

          {activeTab === "craft" && (
            <ComponentLabPage
              selectedStoryId={selectedStoryId}
              onSelectStory={setSelectedStoryId}
              dark={dark}
              viewport={viewport}
              onViewportChange={setViewport}
              notify={notify}
              onJumpToTab={setActiveTab}
            />
          )}

          {activeTab === "flows" && (
            <UxFlowsPage
              activeJourney={activeJourney}
              onSelectJourney={setActiveJourney}
              dark={dark}
              onToggleDark={() => setDark((v) => !v)}
              viewport={viewport}
              onViewportChange={setViewport}
              notify={notify}
            />
          )}

          {activeTab === "lab" && (
            <OssAdoptLabPage
              activeExperiment={activeExperiment}
              onSelectExperiment={setActiveExperiment}
              dark={dark}
              viewport={viewport}
              onViewportChange={setViewport}
              notify={notify}
            />
          )}
        </main>

        <StudioCommandSearch
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          targets={searchTargets}
        />

        <TokenCraftTuner
          open={tunerOpen}
          onClose={() => setTunerOpen(false)}
          value={tokenTune}
          dark={dark}
          onChange={setTokenTune}
          onReset={() => {
            setTokenTune(DEFAULT_TOKEN_TUNE);
            notify("已恢复 Silan 瓷白 / 曜石基准 Token");
          }}
          notify={notify}
        />

        <Toaster
          position="bottom-right"
          theme={dark ? "dark" : "light"}
          toastOptions={{
            className: "silan-toast-item mat-glass-chrome text-ui text-ink",
          }}
        />
      </div>
    </SilanMotionProvider>
  );
}
