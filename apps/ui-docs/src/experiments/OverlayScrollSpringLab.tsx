import { useCallback, useRef, useState } from "react";
import { AnimatePresence, motion, type Transition } from "motion/react";
import { Badge, Button, ScrollShadow, SegmentedControl, cn } from "@silan/ui/core";
import { ArrowDown, ArrowUp, FileText, Lightning, SlidersHorizontal, X } from "@silan/ui/icons";
import {
  SILAN_SPRING_GLIDE,
  SILAN_SPRING_SNAPPY,
  SILAN_TRANSITION_INSTANT,
  useSilanReducedMotion,
} from "@silan/ui/motion";
import type { StudioViewport } from "../lib/studioTypes";

export type SpringPresetId = "snappy" | "glide" | "instant";
export type ScrollJumpId = "top" | "middle" | "bottom";
export type ScrollCompareMode = "ab" | "a" | "b";

export interface OverlayScrollSpringLabProps {
  displayMode?: ScrollCompareMode;
  viewport?: StudioViewport;
  dark?: boolean;
  notify?: (msg: string) => void;
}

const SPRING_OPTIONS: readonly SpringPresetId[] = ["snappy", "glide", "instant"];
const SPRING_LABELS: Record<SpringPresetId, string> = {
  snappy: "Snappy",
  glide: "Glide",
  instant: "Instant",
};

const SPRING_META: Record<SpringPresetId, { transition: Transition; spec: string; note: string }> = {
  snappy: {
    transition: SILAN_SPRING_SNAPPY,
    spec: "stiffness 460 / damping 36 / mass 0.72",
    note: "清脆收束，适合弹出卡片与高频浮层",
  },
  glide: {
    transition: SILAN_SPRING_GLIDE,
    spec: "stiffness 520 / damping 40 / mass 0.65",
    note: "平滑顺滑，适合侧栏滑块与连贯视窗切换",
  },
  instant: {
    transition: SILAN_TRANSITION_INSTANT,
    spec: "duration 0s (zero spring)",
    note: "零动画直出，用于对比无障碍即时降级",
  },
};

const JUMP_OPTIONS: readonly ScrollJumpId[] = ["top", "middle", "bottom"];
const JUMP_LABELS: Record<ScrollJumpId, string> = {
  top: "顶部 Top",
  middle: "中部 Middle",
  bottom: "底部 Bottom",
};

interface SampleNoteItem {
  id: string;
  title: string;
  tag: string;
  updated: string;
  summary: string;
}

const SAMPLE_ITEMS: readonly SampleNoteItem[] = [
  { id: "n1", title: "周日阳台植物浇水与光照记录", tag: "生活", updated: "10 分钟前", summary: "龟背竹换盆后需避开正午直射，每周四检查盆土湿度。" },
  { id: "n2", title: "秋季徒步路线与轻量化装备清单", tag: "出行", updated: "1 小时前", summary: "保留防风外壳、头灯与 1.5L 补水袋，总重控制在 4.2kg 以内。" },
  { id: "n3", title: "书摘：界面设计中的材质克制原则", tag: "阅读", updated: "昨天", summary: "留白本身即是结构，边缘柔光应服务于可读性而非装饰堆砌。" },
  { id: "n4", title: "家庭常备药箱有效期季度核查", tag: "居家", updated: "2 天前", summary: "退热贴与生理盐水需在月底前补齐，已标注收纳盒位置。" },
  { id: "n5", title: "胶片冲洗批次与色彩偏好索引", tag: "摄影", updated: "3 天前", summary: "阴天室外偏爱低饱和自然白平衡，暗部保留胶片颗粒层次。" },
  { id: "n6", title: "月度水电与宽带账单核对记录", tag: "财务", updated: "4 天前", summary: "本月电费与上月基本持平，宽带自动续约提醒设在 25 日。" },
  { id: "n7", title: "播客灵感与值得复听的访谈片段", tag: "学习", updated: "5 天前", summary: "记录关于长期个人知识整理的三条实践：及时归档、少建深层目录。" },
  { id: "n8", title: "手冲咖啡研磨度与水温对照日志", tag: "兴趣", updated: "1 周前", summary: "浅烘埃塞豆采用 91℃ 水温与中细研磨，两分钟内完成萃取风味最净。" },
  { id: "n9", title: "牙科年度检查与洗牙复诊提醒", tag: "健康", updated: "2 周前", summary: "下次预约时间安排在工作日傍晚，提前一天确认诊所短信通知。" },
];

export function OverlayScrollSpringLab({
  displayMode = "ab",
  viewport = "desktop",
  notify,
}: OverlayScrollSpringLabProps) {
  const reducedMotion = useSilanReducedMotion();
  const [overlayOpen, setOverlayOpen] = useState(true);
  const [selectedId, setSelectedId] = useState<string>(SAMPLE_ITEMS[2].id);
  const [preset, setPreset] = useState<SpringPresetId>("snappy");
  const [jumpPos, setJumpPos] = useState<ScrollJumpId>("top");
  const [scrollBEdges, setScrollBEdges] = useState<{ top: boolean; bottom: boolean }>({ top: false, bottom: true });

  const listARef = useRef<HTMLDivElement | null>(null);
  const listBRef = useRef<HTMLDivElement | null>(null);

  const selectedItem = SAMPLE_ITEMS.find((item) => item.id === selectedId) ?? SAMPLE_ITEMS[0];
  const effectiveTransition: Transition = reducedMotion ? SILAN_TRANSITION_INSTANT : SPRING_META[preset].transition;
  const allowSpring = !reducedMotion && preset !== "instant";

  const syncScrollTo = useCallback(
    (pos: ScrollJumpId) => {
      setJumpPos(pos);
      const behavior: ScrollBehavior = allowSpring ? "smooth" : "auto";
      for (const el of [listARef.current, listBRef.current]) {
        if (!el) continue;
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        const target = pos === "top" ? 0 : pos === "bottom" ? maxTop : Math.round(maxTop * 0.5);
        el.scrollTo({ top: target, behavior });
      }
    },
    [allowSpring],
  );

  const handleSelectRow = (item: SampleNoteItem) => {
    setSelectedId(item.id);
    setOverlayOpen(true);
  };

  const handleScrollB = () => {
    const el = listBRef.current;
    if (!el) return;
    setScrollBEdges({
      top: el.scrollTop > 1,
      bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1,
    });
  };

  const showA = displayMode === "ab" || displayMode === "a";
  const showB = displayMode === "ab" || displayMode === "b";
  const isMobile = viewport === "mobile";

  const paneA = (
    <section className="mat-card flex flex-col gap-3 rounded-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge tone="neutral" mono className="font-normal">A · 现行</Badge>
            <h3 className="text-base font-medium text-ink">静态裁剪滚动 + 即时浮层</h3>
          </div>
          <p className="text-meta leading-ui text-ink-3">
            常规 <span className="font-mono font-normal text-ink-2">overflow-y-auto</span> 边缘硬裁切，浮层线性直显，无卡片触感反馈
          </p>
        </div>
        <Badge tone="neutral" mono className="font-normal">hard-clip</Badge>
      </div>

      <div className="relative overflow-hidden rounded-row border border-line bg-page">
        <div ref={listARef} className="h-64 overflow-y-auto p-2.5">
          <div className="flex flex-col gap-1.5">
            {SAMPLE_ITEMS.map((item) => {
              const active = item.id === selectedItem.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectRow(item)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-row border px-3 py-2 text-left transition-colors",
                    active ? "border-line-accent bg-accent-tint/60 text-ink" : "border-line-soft bg-surface hover:bg-hover",
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-ui font-medium text-ink">{item.title}</div>
                    <div className="truncate text-micro text-ink-3">{item.summary}</div>
                  </div>
                  <Badge tone={active ? "accent" : "neutral"}>{item.tag}</Badge>
                </button>
              );
            })}
          </div>
        </div>

        {/* Instant linear overlay */}
        {overlayOpen && (
          <div
            role="dialog"
            aria-label="现行即时浮层预览"
            className="absolute right-3 bottom-3 left-3 rounded-popover border border-line-strong bg-surface p-3 shadow-raised"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5 text-ui font-medium text-ink">
                <FileText size={14} className="text-ink-3" />
                <span className="truncate">{selectedItem.title}</span>
              </div>
              <button
                type="button"
                aria-label="关闭现行浮层"
                onClick={() => setOverlayOpen(false)}
                className="rounded-control p-1 text-ink-3 hover:bg-hover hover:text-ink"
              >
                <X size={13} />
              </button>
            </div>
            <p className="mt-1.5 text-meta leading-prose text-ink-2">{selectedItem.summary}</p>
            <div className="mt-2 flex items-center justify-between text-micro text-ink-3">
              <span>更新于 {selectedItem.updated}</span>
              <span className="font-mono font-normal">instant toggle</span>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3 text-meta text-ink-3">
        <span>边缘感知：文字被容器边框直接截断</span>
        <span className="font-mono font-normal">0ms 弹层</span>
      </div>
    </section>
  );

  const paneB = (
    <section className="mat-card flex flex-col gap-3 rounded-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge tone="accent" mono className="font-normal">B · 候选</Badge>
            <h3 className="text-base font-medium text-ink">ScrollShadow + Motion 弹簧校准</h3>
          </div>
          <p className="text-meta leading-ui text-ink-3">
            真实 <span className="font-mono font-normal text-ink-2">@silan/ui/core ScrollShadow</span> 边缘柔光渐隐 + 阻尼校准浮层与轻量卡片抬升
          </p>
        </div>
        <Badge tone={reducedMotion ? "amber" : "accent"} mono className="font-normal">
          {reducedMotion ? "reduced->instant" : preset}
        </Badge>
      </div>

      <div className="relative overflow-hidden rounded-row border border-line bg-page">
        <ScrollShadow
          ref={listBRef}
          size={32}
          onScroll={handleScrollB}
          className="h-64 p-2.5"
        >
          <div className="flex flex-col gap-1.5">
            {SAMPLE_ITEMS.map((item) => {
              const active = item.id === selectedItem.id;
              return (
                <motion.button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectRow(item)}
                  whileHover={allowSpring ? { y: -1.5 } : undefined}
                  whileTap={allowSpring ? { scale: 0.99 } : undefined}
                  transition={effectiveTransition}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-row border px-3 py-2 text-left transition-colors will-change-transform",
                    active ? "border-line-accent bg-accent-tint/70 text-ink shadow-pill" : "border-line-soft bg-surface hover:border-line-strong",
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-ui font-medium text-ink">{item.title}</div>
                    <div className="truncate text-micro text-ink-3">{item.summary}</div>
                  </div>
                  <Badge tone={active ? "accent" : "neutral"}>{item.tag}</Badge>
                </motion.button>
              );
            })}
          </div>
        </ScrollShadow>

        {/* Spring-calibrated Liquid Glass Popover */}
        <AnimatePresence>
          {overlayOpen && (
            <motion.div
              key={`overlay-${selectedItem.id}`}
              role="dialog"
              aria-label="候选弹簧校准浮层预览"
              initial={allowSpring ? { opacity: 0, y: 10, scale: 0.97 } : false}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={allowSpring ? { opacity: 0, y: 8, scale: 0.98 } : undefined}
              transition={effectiveTransition}
              className="mat-glass-chrome absolute right-3 bottom-3 left-3 rounded-popover p-3 will-change-transform"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-ui font-medium text-ink">
                  <FileText size={14} className="text-accent" />
                  <span className="truncate">{selectedItem.title}</span>
                </div>
                <button
                  type="button"
                  aria-label="关闭候选浮层"
                  onClick={() => setOverlayOpen(false)}
                  className="rounded-control p-1 text-ink-3 hover:bg-hover hover:text-ink"
                >
                  <X size={13} />
                </button>
              </div>
              <p className="mt-1.5 text-meta leading-prose text-ink-2">{selectedItem.summary}</p>
              <div className="mt-2 flex items-center justify-between text-micro text-ink-3">
                <span>更新于 {selectedItem.updated}</span>
                <span className="font-mono font-normal text-accent-ink">
                  {reducedMotion ? "reduced: instant" : `spring · ${SPRING_LABELS[preset]}`}
                </span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3 text-meta text-ink-3">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1">
            <ArrowUp size={11} className={scrollBEdges.top ? "text-accent" : "text-ink-4"} />
            <span>顶渐隐：{scrollBEdges.top ? "开" : "关"}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <ArrowDown size={11} className={scrollBEdges.bottom ? "text-accent" : "text-ink-4"} />
            <span>底渐隐：{scrollBEdges.bottom ? "开" : "关"}</span>
          </span>
        </div>
        <span className="font-mono font-normal text-ink-3">{SPRING_META[preset].spec}</span>
      </div>
    </section>
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Synchronized Overlay, Scroll Jump & Spring Controls */}
      <div className="mat-card-subtle flex flex-col gap-3 rounded-card p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={overlayOpen ? "secondary" : "primary"}
              onClick={() => {
                setOverlayOpen((prev) => !prev);
                notify?.(overlayOpen ? "已同步关闭双侧浮层" : "已同步弹出双侧浮层");
              }}
            >
              <Lightning size={13} />
              <span>{overlayOpen ? "收起浮层" : "弹出浮层"}</span>
            </Button>

            <div className="flex items-center gap-2">
              <span className="text-meta font-medium text-ink-2">滚动定位</span>
              <SegmentedControl
                options={JUMP_OPTIONS}
                value={jumpPos}
                onChange={syncScrollTo}
                labels={JUMP_LABELS}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SlidersHorizontal size={14} className="text-accent" />
            <span className="text-meta font-medium text-ink-2">弹簧参数</span>
            <SegmentedControl
              options={SPRING_OPTIONS}
              value={preset}
              onChange={setPreset}
              labels={SPRING_LABELS}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5 text-meta text-ink-3">
          <span>{SPRING_META[preset].note}</span>
          <span className="font-mono font-normal text-ink-2">
            {reducedMotion ? "当前全局已开启减少动态效果：自动降级为 Instant" : SPRING_META[preset].spec}
          </span>
        </div>
      </div>

      {/* Side-by-Side / Single Stage */}
      <div
        className={cn(
          "grid gap-4",
          !isMobile && displayMode === "ab" ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1",
        )}
      >
        {showA && (isMobile ? <div className="studio-mobile-bezel mx-auto p-3">{paneA}</div> : paneA)}
        {showB && (isMobile ? <div className="studio-mobile-bezel mx-auto p-3">{paneB}</div> : paneB)}
      </div>
    </div>
  );
}
