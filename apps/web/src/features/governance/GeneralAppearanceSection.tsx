import { Kbd, SegmentedControl } from "@silan/ui";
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

const SHORTCUTS = [
  { title: "打开全局命令面板", desc: "快速跳转空间、文档或执行操作", keys: "⌘ K" },
  { title: "切换右侧协创面板", desc: "展开或收起动态笔记与文件对照栏", keys: "⌘ ." },
  { title: "切换五大主工作面", desc: "对话 / 今日 / 文档 / 空间 / 设置", keys: "⌘ 1–5" },
  { title: "新建独立支线对话", desc: "在不打断主对话的前提下分流长任务", keys: "⌘ N" },
  { title: "查看当前引用上下文", desc: "展开当前空间关联的文档与权限来源", keys: "⌘ I" },
] as const;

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
    <>
      <Frame>
        <FrameHeader>
          <FrameTitle>外观与主题色</FrameTitle>
          <FrameDescription>
            保持 96% 纯中性工作台秩序，支持浅色/暗黑模式与 6 套旗舰微点缀色实时热切。
          </FrameDescription>
        </FrameHeader>
        <FramePanel className="divide-y divide-border-hairline p-0">
          <div className="px-4">
            <SettingsRow
              title="明暗模式"
              description="切换浅色纸面与深邃暗黑工作台主题。"
              control={
                <SegmentedControl
                  size="sm"
                  value={theme}
                  onValueChange={(v) => {
                    if (v === "light" || v === "dark") onThemeChange?.(v);
                  }}
                  aria-label="外观明暗模式"
                >
                  <SegmentedControl.Item value="light">浅色</SegmentedControl.Item>
                  <SegmentedControl.Item value="dark">暗黑</SegmentedControl.Item>
                </SegmentedControl>
              }
            />
          </div>

          <div className="px-4">
            <SettingsRow
              title="微点缀色（6 套旗舰方案）"
              description="仅克制应用于焦点态与关键按钮，即点即生效。"
              control={
                <div
                  className="flex flex-wrap items-center justify-end gap-1.5"
                  data-settings-accent-picker=""
                >
                  {SILAN_ACCENT_PRESETS.map((preset) => {
                    const active = accent === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-accent-option={preset.id}
                        aria-pressed={active}
                        onClick={() => {
                          onAccentChange?.(preset.id);
                          onNotify(`已切换点缀色为「${preset.name}」。`);
                        }}
                        className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors ${
                          active
                            ? "border-foreground/45 bg-fill-active font-medium text-foreground"
                            : "border-border-hairline bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="size-2.5 rounded-full"
                          style={{
                            backgroundColor:
                              theme === "dark" ? preset.darkHex : preset.lightHex,
                          }}
                        />
                        <span>{preset.name}</span>
                      </button>
                    );
                  })}
                </div>
              }
            />
          </div>

          <div className="px-4">
            <SettingsRow
              title="动效偏好"
              description="开启减少动效时将立即关闭非必要的弹性与过渡动画。"
              control={
                <SegmentedControl
                  size="sm"
                  value={motion}
                  onValueChange={(v) => {
                    if (v === "full" || v === "reduced") onMotionChange?.(v);
                  }}
                  aria-label="界面动效偏好"
                >
                  <SegmentedControl.Item value="full">标准动效</SegmentedControl.Item>
                  <SegmentedControl.Item value="reduced">减少动效</SegmentedControl.Item>
                </SegmentedControl>
              }
            />
          </div>
        </FramePanel>
      </Frame>

      <Frame>
        <FrameHeader>
          <FrameTitle>桌面快捷键速查</FrameTitle>
          <FrameDescription>全站高频导航与面板控制均可脱离鼠标直达。</FrameDescription>
        </FrameHeader>
        <FramePanel className="divide-y divide-border-hairline p-0">
          {SHORTCUTS.map((row) => (
            <div key={row.keys} className="px-4">
              <SettingsRow
                title={row.title}
                description={row.desc}
                control={<Kbd>{row.keys}</Kbd>}
              />
            </div>
          ))}
        </FramePanel>
      </Frame>
    </>
  );
}
