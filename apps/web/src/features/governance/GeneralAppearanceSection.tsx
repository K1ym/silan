import { SegmentedControl } from "@silan/ui";
import { SettingsRow } from "@silan/ui/components";
import {
  SILAN_ACCENT_PRESETS,
  type AccentPresetId,
  type MotionMode,
  type ThemeMode,
} from "@silan/ui/foundation";

export interface GeneralAppearanceSectionProps {
  theme: ThemeMode;
  accent: AccentPresetId;
  motion: MotionMode;
  onThemeChange?: (theme: ThemeMode) => void;
  onAccentChange?: (accent: AccentPresetId) => void;
  onMotionChange?: (motion: MotionMode) => void;
  onNotify: (message: string) => void;
}

export function GeneralAppearanceSection({
  theme,
  accent,
  motion,
  onThemeChange,
  onAccentChange,
  onMotionChange,
  onNotify,
}: GeneralAppearanceSectionProps) {
  return (
    <section
      aria-label="外观与常规"
      className="flex flex-col rounded-card bg-card px-5 py-4 text-card-foreground shadow-card"
    >
      <div className="flex flex-col gap-1 pb-3">
        <h2 className="m-0 text-[15px] font-semibold tracking-tight text-foreground">
          外观与动效
        </h2>
        <p className="m-0 text-[13px] text-muted-foreground">
          自定义纸面明暗、微点缀色与界面过渡动效，即时生效。
        </p>
      </div>

      <div className="divide-y divide-border/70 border-t border-border/70">
        <SettingsRow
          title="主题模式"
          description="在温润珠光浅色纸面与深色夜间炭黑之间切换。"
          control={
            <SegmentedControl
              size="sm"
              value={theme}
              onValueChange={(v) => {
                if (v === "light" || v === "dark") onThemeChange?.(v);
              }}
              aria-label="主题模式"
            >
              <SegmentedControl.Item value="light">浅色</SegmentedControl.Item>
              <SegmentedControl.Item value="dark">深色</SegmentedControl.Item>
            </SegmentedControl>
          }
        />

        <SettingsRow
          title="微点缀色"
          description="仅克制用于激活焦点与高权重确认按钮。"
          control={
            <div
              className="flex flex-wrap items-center gap-2"
              data-settings-accent-picker=""
            >
              {SILAN_ACCENT_PRESETS.map((preset) => {
                const active = accent === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.name}
                    aria-label={preset.name}
                    data-accent={preset.id}
                    data-accent-option={preset.id}
                    aria-pressed={active}
                    onClick={() => {
                      onAccentChange?.(preset.id);
                      onNotify(`已切换强调色为「${preset.name}」。`);
                    }}
                    className={`inline-flex size-6 cursor-pointer items-center justify-center rounded-full border transition-transform ${
                      active
                        ? "scale-110 border-foreground ring-2 ring-foreground/20"
                        : "border-border-strong/60 hover:scale-105"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="size-4 rounded-full bg-brand"
                    />
                  </button>
                );
              })}
            </div>
          }
        />

        <SettingsRow
          title="界面动效"
          description="减弱动效可关闭非必要的弹簧与过渡动画。"
          control={
            <SegmentedControl
              size="sm"
              value={motion}
              onValueChange={(v) => {
                if (v === "full" || v === "reduced") onMotionChange?.(v);
              }}
              aria-label="界面动效偏好"
            >
              <SegmentedControl.Item value="full">标准</SegmentedControl.Item>
              <SegmentedControl.Item value="reduced">减弱</SegmentedControl.Item>
            </SegmentedControl>
          }
        />
      </div>
    </section>
  );
}
