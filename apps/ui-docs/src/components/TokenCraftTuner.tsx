import { useMemo } from "react";
import {
  Badge,
  Button,
  CopyButton,
  IconButton,
  OverlaySheet,
  ScrollShadow,
  SegmentedControl,
  Switch,
  cn,
} from "@silan/ui/core";
import { ArrowCounterClockwise, SlidersHorizontal, X } from "@silan/ui/icons";
import {
  DEFAULT_TOKEN_TUNE,
  buildTokenCssDiff,
  isTokenTuneDirty,
  type StudioDensity,
  type TokenTuneState,
} from "../lib/studioTypes";

export interface TokenCraftTunerProps {
  open: boolean;
  onClose: () => void;
  value: TokenTuneState;
  dark: boolean;
  onChange: (next: TokenTuneState) => void;
  onReset: () => void;
  notify: (msg: string) => void;
}

type NumericDialKey =
  | "radiusScale"
  | "borderContrast"
  | "surfaceLift"
  | "cobaltLightness"
  | "leadingScale"
  | "shadowDepth";

interface NumericDialSpec {
  key: NumericDialKey;
  label: string;
  tokenHint: string;
  min: number;
  max: number;
  step: number;
  minLabel: string;
  maxLabel: string;
  format: (v: number) => string;
  showAccentSwatch?: boolean;
}

const NUMERIC_DIALS: readonly NumericDialSpec[] = [
  {
    key: "radiusScale",
    label: "圆角缩放",
    tokenHint: "--radius-*",
    min: 0.5,
    max: 1.6,
    step: 0.05,
    minLabel: "0.50× 锐利",
    maxLabel: "1.60× 温润",
    format: (v) => `${v.toFixed(2)}×`,
  },
  {
    key: "borderContrast",
    label: "边框对比度",
    tokenHint: "--line / --line-strong",
    min: 0.5,
    max: 1.8,
    step: 0.1,
    minLabel: "0.5× 极轻",
    maxLabel: "1.8× 清晰",
    format: (v) => `${v.toFixed(1)}×`,
  },
  {
    key: "surfaceLift",
    label: "表面灰阶抬升",
    tokenHint: "--canvas / --surface",
    min: -3,
    max: 6,
    step: 1,
    minLabel: "-3% 贴合",
    maxLabel: "+6% 层次",
    format: (v) => (v > 0 ? `+${v}%` : `${v}%`),
  },
  {
    key: "cobaltLightness",
    label: "勿忘我钴蓝明度",
    tokenHint: "--accent / --accent-ink",
    min: -18,
    max: 18,
    step: 2,
    minLabel: "-18% 沉稳",
    maxLabel: "+18% 明朗",
    format: (v) => (v > 0 ? `+${v}%` : `${v}%`),
    showAccentSwatch: true,
  },
  {
    key: "leadingScale",
    label: "排版行高倍率",
    tokenHint: "--leading-ui / --leading-prose",
    min: 0.9,
    max: 1.25,
    step: 0.05,
    minLabel: "0.90× 紧凑",
    maxLabel: "1.25× 宽松",
    format: (v) => `${v.toFixed(2)}×`,
  },
  {
    key: "shadowDepth",
    label: "阴影层级",
    tokenHint: "--shadow-card",
    min: 0,
    max: 1.6,
    step: 0.2,
    minLabel: "0.0× 扁平",
    maxLabel: "1.6× 立体",
    format: (v) => (v === 0 ? "0.0× 扁平" : `${v.toFixed(1)}×`),
  },
];

const DENSITY_OPTIONS: readonly StudioDensity[] = ["compact", "comfortable", "spacious"];

const DENSITY_LABELS: Record<StudioDensity, string> = {
  compact: "紧凑",
  comfortable: "标准",
  spacious: "舒展",
};

function countModifiedDials(value: TokenTuneState): number {
  let count = 0;
  if (value.radiusScale !== DEFAULT_TOKEN_TUNE.radiusScale) count += 1;
  if (value.borderContrast !== DEFAULT_TOKEN_TUNE.borderContrast) count += 1;
  if (value.surfaceLift !== DEFAULT_TOKEN_TUNE.surfaceLift) count += 1;
  if (value.cobaltLightness !== DEFAULT_TOKEN_TUNE.cobaltLightness) count += 1;
  if (value.leadingScale !== DEFAULT_TOKEN_TUNE.leadingScale) count += 1;
  if (value.shadowDepth !== DEFAULT_TOKEN_TUNE.shadowDepth) count += 1;
  if (value.density !== DEFAULT_TOKEN_TUNE.density) count += 1;
  if (value.reducedMotion !== DEFAULT_TOKEN_TUNE.reducedMotion) count += 1;
  return count;
}

export function TokenCraftTuner({
  open,
  onClose,
  value,
  dark,
  onChange,
  onReset,
  notify,
}: TokenCraftTunerProps) {
  const dirty = isTokenTuneDirty(value);
  const modifiedCount = countModifiedDials(value);
  const cssDiff = useMemo(() => buildTokenCssDiff(value, dark), [value, dark]);

  const updateNumericDial = (key: NumericDialKey, raw: number) => {
    const normalized = Math.round(raw * 100) / 100;
    onChange({ ...value, [key]: normalized });
  };

  return (
    <OverlaySheet
      open={open}
      side="right"
      label="Token 工艺调音台"
      onClose={onClose}
    >
      <div className="mat-sheet flex h-full w-[min(420px,calc(100vw-16px))] flex-col overflow-hidden rounded-sheet">
        <div className="mat-sheet-header flex shrink-0 items-center justify-between gap-2 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <SlidersHorizontal size={16} weight="duotone" className="shrink-0 text-accent-ink" />
            <h2 className="truncate font-display text-base font-medium tracking-heading text-ink">
              Token 工艺调音台
            </h2>
            <Badge tone={dirty ? "accent" : "neutral"} pill>
              {dirty ? `已调校 ${modifiedCount} 项` : "基准默认"}
            </Badge>
          </div>
          <IconButton
            size="sm"
            shape="round"
            aria-label="关闭 Token 工艺调音台"
            onClick={onClose}
          >
            <X size={15} />
          </IconButton>
        </div>

        <ScrollShadow className="min-h-0 flex-1 space-y-4 px-4 py-3.5">
          <p className="text-meta leading-ui text-ink-3">
            实时调节 7 项视觉工艺旋钮与动效策略，变更将直接作用于全站 CSS 变量并自动生成可粘贴的 Token Diff。
          </p>

          <div className="space-y-3">
            {NUMERIC_DIALS.map((dial) => {
              const current = value[dial.key];
              const isChanged = current !== DEFAULT_TOKEN_TUNE[dial.key];
              return (
                <div
                  key={dial.key}
                  className="mat-card-subtle space-y-2 rounded-card px-3.5 py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {dial.showAccentSwatch && (
                        <span
                          aria-hidden="true"
                          className="size-3 shrink-0 rounded-full border border-line-strong bg-accent"
                        />
                      )}
                      <label
                        htmlFor={`dial-${dial.key}`}
                        className="truncate text-ui font-medium text-ink"
                      >
                        {dial.label}
                      </label>
                      <span className="hidden truncate font-mono text-micro text-ink-4 sm:inline">
                        {dial.tokenHint}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {isChanged && (
                        <button
                          type="button"
                          onClick={() => updateNumericDial(dial.key, DEFAULT_TOKEN_TUNE[dial.key])}
                          className="text-micro text-accent-ink transition-opacity duration-fast hover:opacity-80"
                        >
                          重置
                        </button>
                      )}
                      <span
                        className={cn(
                          "font-mono text-meta tabular-nums",
                          isChanged ? "text-accent-ink" : "text-ink-2",
                        )}
                      >
                        {dial.format(current)}
                      </span>
                    </div>
                  </div>

                  <input
                    id={`dial-${dial.key}`}
                    type="range"
                    min={dial.min}
                    max={dial.max}
                    step={dial.step}
                    value={current}
                    aria-label={dial.label}
                    onChange={(event) => updateNumericDial(dial.key, Number(event.currentTarget.value))}
                    className="silan-range h-1.5 w-full"
                  />

                  <div className="flex items-center justify-between font-mono text-micro text-ink-4">
                    <span>{dial.minLabel}</span>
                    <span>{dial.maxLabel}</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mat-card-subtle space-y-2 rounded-card px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui font-medium text-ink">控件密度</span>
              <span className="font-mono text-micro text-ink-4">data-studio-density</span>
            </div>
            <SegmentedControl
              options={DENSITY_OPTIONS}
              value={value.density}
              onChange={(density) => onChange({ ...value, density })}
              labels={DENSITY_LABELS}
              className="w-full"
            />
          </div>

          <div className="mat-card-subtle flex items-center justify-between gap-3 rounded-card px-3.5 py-3">
            <div className="min-w-0 space-y-0.5">
              <div className="text-ui font-medium text-ink">减弱动效</div>
              <p className="text-meta text-ink-3">
                关闭弹簧与过渡动效，校验无障碍静态质感
              </p>
            </div>
            <Switch
              checked={value.reducedMotion}
              onChange={(reducedMotion) => onChange({ ...value, reducedMotion })}
              label="减弱动效"
            />
          </div>

          <section aria-label="CSS Token Diff 预览" className="space-y-2 pb-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui font-medium text-ink">CSS Token Diff</span>
              <Badge tone={dirty ? "accent" : "neutral"} mono>
                {dark ? ":root.dark" : ":root"}
              </Badge>
            </div>
            <pre className="studio-code-pre max-h-44 overflow-auto rounded-card border border-line bg-page p-3 text-ink-2">
              <code>{cssDiff}</code>
            </pre>
          </section>
        </ScrollShadow>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line-soft bg-surface px-4 py-3">
          <Button
            variant="quiet"
            size="sm"
            disabled={!dirty}
            onClick={onReset}
          >
            <ArrowCounterClockwise size={14} />
            <span>恢复默认基准</span>
          </Button>
          <CopyButton
            text={cssDiff}
            size="sm"
            label="复制 CSS Token Diff"
            copiedLabel="已复制 Diff"
            failedLabel="复制失败"
            onCopied={(ok) =>
              notify(ok ? "已复制 CSS Token Diff" : "复制失败，请手动选中代码")
            }
            className="w-auto border border-line bg-page px-3 text-ink shadow-pill hover:border-line-strong hover:bg-hover"
          />
        </div>
      </div>
    </OverlaySheet>
  );
}
