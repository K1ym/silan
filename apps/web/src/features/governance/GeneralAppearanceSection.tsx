import { SegmentedControl } from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  SettingsRow,
} from "@silan/ui/components";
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
    <Frame>
      <FrameHeader>
        <FrameTitle>外观与常规</FrameTitle>
        <FrameDescription>自定义主题明暗、强调色与界面动效，即时生效。</FrameDescription>
      </FrameHeader>
      <FramePanel className="divide-y divide-border-hairline p-0">
        <div className="px-4">
          <SettingsRow
            title="主题模式"
            description="在浅色纸面与深色夜间之间切换。"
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
        </div>

        <div className="px-4">
          <SettingsRow
            title="强调色"
            description="克制用于焦点与主操作按钮。"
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
                        className="size-4 rounded-full"
                        style={{
                          backgroundColor:
                            theme === "dark" ? preset.darkHex : preset.lightHex,
                        }}
                      />
                    </button>
                  );
                })}
              </div>
            }
          />
        </div>

        <div className="px-4">
          <SettingsRow
            title="界面动效"
            description="减弱动效可关闭非必要的过渡动画。"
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
      </FramePanel>
    </Frame>
  );
}
