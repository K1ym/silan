import { Reorder } from "motion/react";
import {
  ArrowCounterClockwise,
  CaretDown,
  CaretUp,
  Columns,
  DotsSixVertical,
  Rows,
  X,
} from "@/ui/icons";
import type { TodayLayoutPrefs, TodayModuleId, TodayZoneLayout } from "@/lib/v055Contracts";
import { Button } from "@/ui/Button";
import { OverlaySheet } from "@/ui/OverlaySheet";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import { cn } from "@/lib/cn";

const MODULE_META: Record<TodayModuleId, { label: string; desc: string }> = {
  calendar: { label: "日历与日程", desc: "日、周、月视图及已连日历日程" },
  daily_note: { label: "今日随手记", desc: "实时同步至个人空间的动态笔记" },
  followups: { label: "我来跟进 / 对方跟进", desc: "双向跟进事项清单" },
  recent_spaces: { label: "活跃空间", desc: "快速回到最近使用的空间" },
};

export interface TodayLayoutDrawerProps {
  open: boolean;
  prefs: TodayLayoutPrefs;
  onChangePrefs: (next: TodayLayoutPrefs) => void;
  onReset: () => void;
  onClose: () => void;
}

export function TodayLayoutDrawer({
  open,
  prefs,
  onChangePrefs,
  onReset,
  onClose,
}: TodayLayoutDrawerProps) {
  const reducedMotion = useSilanReducedMotion();

  if (!open) return null;

  const toggleModuleVisibility = (id: TodayModuleId) => {
    const isHidden = prefs.hidden.includes(id);
    const hidden = isHidden
      ? prefs.hidden.filter((m) => m !== id)
      : [...prefs.hidden, id];
    onChangePrefs({ ...prefs, hidden });
  };

  const moveModule = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= prefs.order.length) return;
    const order = [...prefs.order];
    const [moved] = order.splice(index, 1);
    order.splice(target, 0, moved);
    onChangePrefs({ ...prefs, order });
  };

  const setZoneLayout = (zoneLayout: TodayZoneLayout) => {
    onChangePrefs({ ...prefs, zoneLayout });
  };

  const drawerBody = (
    <div
      role="dialog"
      aria-label="自定义 Today 布局"
      className="mat-glass-chrome flex h-full w-80 max-w-full flex-col rounded-sheet sm:w-96"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line-soft px-5 py-4">
        <h2 className="font-display text-subhead font-heading text-ink">自定义布局</h2>
        <button
          type="button"
          aria-label="关闭布局抽屉"
          onClick={onClose}
          className="inline-flex size-8 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-ink"
        >
          <X size={16} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div>
          <h3 className="mb-2 text-meta font-heading text-ink-3">版面</h3>
          <div role="group" aria-label="版面布局模式" className="mat-segmented grid grid-cols-2 gap-1 rounded-row p-1">
            <button
              type="button"
              aria-pressed={prefs.zoneLayout === "full"}
              onClick={() => setZoneLayout("full")}
              className={cn(
                "inline-flex h-8 items-center justify-center gap-1.5 rounded-control text-ui transition-colors",
                prefs.zoneLayout === "full"
                  ? "bg-surface font-medium text-ink shadow-hairline"
                  : "text-ink-3 hover:text-ink",
              )}
            >
              <Rows size={14} />
              <span>单栏全宽</span>
            </button>
            <button
              type="button"
              aria-pressed={prefs.zoneLayout === "split"}
              onClick={() => setZoneLayout("split")}
              className={cn(
                "inline-flex h-8 items-center justify-center gap-1.5 rounded-control text-ui transition-colors",
                prefs.zoneLayout === "split"
                  ? "bg-surface font-medium text-ink shadow-hairline"
                  : "text-ink-3 hover:text-ink",
              )}
            >
              <Columns size={14} />
              <span>双栏视图</span>
            </button>
          </div>
        </div>

        <div className="mt-6">
          <h3 className="mb-2 text-meta font-heading text-ink-3">显示与顺序</h3>
          <Reorder.Group
            axis="y"
            values={prefs.order}
            onReorder={(order) => onChangePrefs({ ...prefs, order })}
            className="flex flex-col divide-y divide-line-soft"
          >
            {prefs.order.map((id, index) => {
              const meta = MODULE_META[id];
              const visible = !prefs.hidden.includes(id);
              return (
                <Reorder.Item
                  key={id}
                  value={id}
                  dragListener={!reducedMotion}
                  layout={reducedMotion ? undefined : "position"}
                  transition={reducedMotion ? { duration: 0 } : undefined}
                  className="flex items-center justify-between gap-2 py-3 select-none"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <DotsSixVertical size={15} className="shrink-0 text-ink-4" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="truncate text-ui font-medium text-ink">{meta.label}</div>
                      <div className="truncate text-micro text-ink-4">{meta.desc}</div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={index === 0}
                      aria-label={`上移 ${meta.label}`}
                      onClick={() => moveModule(index, -1)}
                      className="inline-flex size-7 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-30"
                    >
                      <CaretUp size={13} />
                    </button>
                    <button
                      type="button"
                      disabled={index === prefs.order.length - 1}
                      aria-label={`下移 ${meta.label}`}
                      onClick={() => moveModule(index, 1)}
                      className="inline-flex size-7 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-30"
                    >
                      <CaretDown size={13} />
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={visible}
                      aria-label={`显示 ${meta.label}`}
                      onClick={() => toggleModuleVisibility(id)}
                      className={cn(
                        "ml-1 inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors",
                        visible ? "bg-accent" : "bg-line-strong",
                      )}
                    >
                      <span
                        className={cn(
                          "size-4 rounded-full bg-surface shadow-thumb transition-transform",
                          visible ? "translate-x-4" : "translate-x-0",
                        )}
                      />
                    </button>
                  </div>
                </Reorder.Item>
              );
            })}
          </Reorder.Group>

          <p className="mt-4 text-micro leading-ui text-ink-4">
            拖动或使用上下箭头调整顺序。双栏视图下日历与活跃空间归于右侧时间轨，窄屏自动合为单栏。需要你关注的事项始终按需浮现。
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line-soft px-5 py-3.5">
        <Button variant="quiet" size="sm" onClick={onReset}>
          <ArrowCounterClockwise size={13} />
          <span>恢复默认</span>
        </Button>
        <Button variant="primary" size="sm" onClick={onClose}>
          完成
        </Button>
      </div>
    </div>
  );

  if (typeof document === "undefined") {
    return drawerBody;
  }

  return (
    <OverlaySheet open={open} side="right" label="自定义布局" onClose={onClose}>
      {drawerBody}
    </OverlaySheet>
  );
}
