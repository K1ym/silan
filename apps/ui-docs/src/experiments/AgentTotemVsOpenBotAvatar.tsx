import { useCallback, useEffect, useId, useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { motion, useSpring } from "motion/react";
import { Badge, Button, SegmentedControl, Switch, cn } from "@silan/ui/core";
import {
  AgentTotem,
  TOTEM_EYES,
  TOTEM_GAZES,
  TOTEM_GLAZES,
  TOTEM_SHAPES,
  resolveTotemSpec,
  type TotemEyeId,
  type TotemGazeId,
  type TotemShapeId,
  type TotemState,
} from "@silan/ui/brand";
import { ArrowCounterClockwise, Compass, Eye } from "@silan/ui/icons";
import { SILAN_SPRING_SNAPPY, SILAN_TRANSITION_INSTANT, useSilanReducedMotion } from "@silan/ui/motion";
import type { StudioViewport } from "../lib/studioTypes";

export type LabAvatarState = "idle" | "thinking" | "speaking" | "happy";
export type LabCompareMode = "ab" | "a" | "b";

export interface AgentTotemVsOpenBotAvatarProps {
  displayMode?: LabCompareMode;
  viewport?: StudioViewport;
  dark?: boolean;
  notify?: (msg: string) => void;
}

const SEED_OPTIONS = ["研究助手", "文档校对", "行程管家", "财务核对"] as const;
type SeedOption = (typeof SEED_OPTIONS)[number];

const STATE_OPTIONS: readonly LabAvatarState[] = ["idle", "thinking", "speaking", "happy"];
const STATE_LABELS: Record<LabAvatarState, string> = { idle: "静候", thinking: "思考", speaking: "回应", happy: "愉悦" };

const SIZE_OPTIONS = ["48", "72", "104"] as const;
type SizeOption = (typeof SIZE_OPTIONS)[number];
const SIZE_LABELS: Record<SizeOption, string> = { "48": "48px", "72": "72px", "104": "104px" };

const TOTEM_STATE_MAP: Record<LabAvatarState, TotemState> = {
  idle: "idle",
  thinking: "thinking",
  speaking: "working",
  happy: "waiting",
};

const AIM_PRESETS: readonly { label: string; x: number; y: number }[] = [
  { label: "左上", x: -0.82, y: -0.62 },
  { label: "正中", x: 0, y: 0 },
  { label: "右上", x: 0.82, y: -0.58 },
  { label: "左下", x: -0.78, y: 0.65 },
  { label: "右下", x: 0.78, y: 0.65 },
];

const SHAPE_PATHS: Partial<Record<TotemShapeId, string>> = {
  arch: "M12 31C12 17.5 20.5 9 32 9C43.5 9 52 17.5 52 31V44C52 50.6 46.6 55 40 55H24C17.4 55 12 50.6 12 44V31Z",
  bell: "M32 9C42.2 9 47.4 16.5 50.0 27.2C52.5 37.2 54.4 45.8 49.4 51.2C45.6 55.2 39.2 56 32 56C24.8 56 18.4 55.2 14.6 51.2C9.6 45.8 11.5 37.2 14.0 27.2C16.6 16.5 21.8 9 32 9Z",
  cloud: "M32 8C39.2 8 44.6 12.6 46 18.6C51.8 20.1 56 25.4 56 32C56 38.6 51.8 43.9 46 45.4C44.6 51.4 39.2 56 32 56C24.8 56 19.4 51.4 18 45.4C12.2 43.9 8 38.6 8 32C8 25.4 12.2 20.1 18 18.6C19.4 12.6 24.8 8 32 8Z",
  drop: "M32 8.5C36.5 8.5 41.8 14.2 46.2 21.2C50.8 28.5 53 33.8 53 39.5C53 49.4 43.8 56 32 56C20.2 56 11 49.4 11 39.5C11 33.8 13.2 28.5 17.8 21.2C22.2 14.2 27.5 8.5 32 8.5Z",
  crest: "M12 22C12 13.8 18.5 9.5 32 9.5C45.5 9.5 52 13.8 52 22V32C52 45.2 42.5 55.5 32 55.5C21.5 55.5 12 45.2 12 32V22Z",
};

function renderPorcelainShape(shape: TotemShapeId): ReactNode {
  if (shape === "pebble") return <circle cx="32" cy="32" r="24" />;
  if (shape === "pillow") return <rect x="9" y="9" width="46" height="46" rx="15" />;
  if (shape === "capsule") return <rect x="6" y="13" width="52" height="38" rx="19" />;
  return <path d={SHAPE_PATHS[shape]} />;
}

interface EyePairGeom {
  lx: number;
  rx: number;
  w: number;
  lh: number;
  rh: number;
  rad: number;
  lcx: number;
  rcx: number;
  lcy: number;
  rcy: number;
}

const RECT_EYE_GEOM: Record<Exclude<TotemEyeId, "observant">, EyePairGeom> = {
  calm: { lx: 23.0, rx: 36.6, w: 4.4, lh: 9.6, rh: 9.6, rad: 2.2, lcx: 24.4, rcx: 38.0, lcy: -2.2, rcy: -2.2 },
  focused: { lx: 21.5, rx: 35.7, w: 6.8, lh: 6.0, rh: 6.0, rad: 3.0, lcx: 23.6, rcx: 37.8, lcy: -1.1, rcy: -1.1 },
  serene: { lx: 23.5, rx: 36.5, w: 4.0, lh: 10.2, rh: 10.2, rad: 2.0, lcx: 24.8, rcx: 37.8, lcy: -2.6, rcy: -2.6 },
  curious: { lx: 23.2, rx: 36.4, w: 4.4, lh: 9.0, rh: 6.8, rad: 2.2, lcx: 24.6, rcx: 37.8, lcy: -2.2, rcy: -1.3 },
  gentle: { lx: 22.8, rx: 36.6, w: 4.6, lh: 8.0, rh: 8.0, rad: 2.3, lcx: 24.2, rcx: 38.0, lcy: -1.7, rcy: -1.7 },
};

function renderTrackedEyes(
  eyes: TotemEyeId,
  state: LabAvatarState,
  cy: number,
  fill: string,
  catchFill: string,
  catchDx: number,
  catchDy: number,
): ReactNode {
  if (state === "happy") {
    return (
      <g fill="none" stroke={fill} strokeWidth="2.8" strokeLinecap="round">
        <path d={`M21.4 ${cy + 1.1} Q25.0 ${cy - 3.6} 28.6 ${cy + 1.1}`} />
        <path d={`M35.4 ${cy + 1.1} Q39.0 ${cy - 3.6} 42.6 ${cy + 1.1}`} />
      </g>
    );
  }
  const hBoost = state === "speaking" ? 0.8 : state === "thinking" ? -0.6 : 0;
  const dx = catchDx * 0.32;
  const dy = catchDy * 0.32;

  if (eyes === "observant") {
    const r = 3.4 + hBoost * 0.25;
    return (
      <>
        <circle cx="25.0" cy={cy} r={r} fill={fill} />
        <circle cx="39.0" cy={cy} r={r} fill={fill} />
        <circle cx={23.9 + dx} cy={cy - 1.2 + dy} r="1.15" fill={catchFill} opacity="0.94" />
        <circle cx={37.9 + dx} cy={cy - 1.2 + dy} r="1.15" fill={catchFill} opacity="0.94" />
      </>
    );
  }

  const g = RECT_EYE_GEOM[eyes];
  return (
    <>
      <rect x={g.lx} y={cy - (g.lh + hBoost) * 0.5} width={g.w} height={g.lh + hBoost} rx={g.rad} fill={fill} />
      <rect x={g.rx} y={cy - (g.rh + hBoost) * 0.5} width={g.w} height={g.rh + hBoost} rx={g.rad} fill={fill} />
      <circle cx={g.lcx + dx} cy={cy + g.lcy + dy} r="1.15" fill={catchFill} opacity="0.93" />
      <circle cx={g.rcx + dx} cy={cy + g.rcy + dy} r="1.15" fill={catchFill} opacity="0.93" />
    </>
  );
}

export interface OpenBotPorcelainAvatarProps {
  seed: string;
  size: number;
  state: LabAvatarState;
  lookX: number;
  lookY: number;
}

/**
 * Isolated Candidate B (MIT `open-bot-avatar` inspired):
 * Mouthless Silan porcelain vessel + spring-damped 2D pointer-tracking eyes & gentle head tilt.
 * Strictly zero neon glow; honors `useSilanReducedMotion()`.
 */
export function OpenBotPorcelainAvatar({ seed, size, state, lookX, lookY }: OpenBotPorcelainAvatarProps) {
  const uid = useId().replace(/:/g, "");
  const reducedMotion = useSilanReducedMotion();
  const [blinking, setBlinking] = useState(false);

  const spec = resolveTotemSpec(seed);
  const glaze = TOTEM_GLAZES[spec.glaze];
  const cy = 32 + TOTEM_SHAPES[spec.shape].yOff;
  const shapeNode = renderPorcelainShape(spec.shape);

  const targetEyeX = state === "thinking" ? lookX * 2.8 + 1.5 : lookX * 3.9;
  const targetEyeY = state === "thinking" ? lookY * 2.0 - 1.6 : lookY * 2.7;
  const targetTilt = reducedMotion ? 0 : state === "thinking" ? lookX * 3.8 - 2.2 : lookX * 5.0;
  const targetShiftX = reducedMotion ? 0 : lookX * 2.4;
  const targetShiftY = reducedMotion ? 0 : lookY * 1.6 + (state === "happy" ? -2.2 : 0);

  const eyeX = useSpring(targetEyeX, { stiffness: 320, damping: 26, mass: 0.48 });
  const eyeY = useSpring(targetEyeY, { stiffness: 320, damping: 26, mass: 0.48 });
  const tilt = useSpring(targetTilt, { stiffness: 220, damping: 24, mass: 0.8 });
  const shiftX = useSpring(targetShiftX, { stiffness: 220, damping: 25, mass: 0.8 });
  const shiftY = useSpring(targetShiftY, { stiffness: 220, damping: 25, mass: 0.8 });

  useEffect(() => {
    if (reducedMotion) {
      eyeX.jump(targetEyeX);
      eyeY.jump(targetEyeY);
      tilt.jump(0);
      shiftX.jump(0);
      shiftY.jump(0);
      return;
    }
    eyeX.set(targetEyeX);
    eyeY.set(targetEyeY);
    tilt.set(targetTilt);
    shiftX.set(targetShiftX);
    shiftY.set(targetShiftY);
  }, [eyeX, eyeY, reducedMotion, shiftX, shiftY, targetEyeX, targetEyeY, targetShiftX, targetShiftY, targetTilt, tilt]);

  useEffect(() => {
    if (reducedMotion || state === "happy") {
      setBlinking(false);
      return;
    }
    let tid: ReturnType<typeof globalThis.setTimeout> | null = null;
    const ms = state === "speaking" ? 3400 : state === "thinking" ? 4600 : 5200;
    const iid = globalThis.setInterval(() => {
      setBlinking(true);
      tid = globalThis.setTimeout(() => setBlinking(false), 130);
    }, ms);
    return () => {
      globalThis.clearInterval(iid);
      if (tid !== null) globalThis.clearTimeout(tid);
    };
  }, [reducedMotion, state]);

  const speakingMotion = !reducedMotion && state === "speaking";

  return (
    <motion.div
      style={{ x: shiftX, y: shiftY, rotate: tilt, width: size, height: size }}
      animate={speakingMotion ? { scale: [1, 1.024, 1] } : { scale: 1 }}
      transition={
        speakingMotion
          ? { duration: 1.5, repeat: Infinity, ease: "easeInOut" }
          : reducedMotion
            ? SILAN_TRANSITION_INSTANT
            : SILAN_SPRING_SNAPPY
      }
      className="relative inline-flex shrink-0 items-center justify-center will-change-transform"
    >
      <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" data-candidate="open-bot-porcelain">
        <defs>
          <clipPath id={`${uid}-clip`}>{shapeNode}</clipPath>
          <radialGradient id={`${uid}-body`} cx="0.34" cy="0.26" r="0.78">
            <stop offset="0%" stopColor={glaze.hi} />
            <stop offset="56%" stopColor={glaze.mid} />
            <stop offset="100%" stopColor={glaze.sh} />
          </radialGradient>
          <linearGradient id={`${uid}-rim`} x1="0.15" y1="0.05" x2="0.85" y2="0.95">
            <stop offset="0%" stopColor={glaze.rim} />
            <stop offset="55%" stopColor="rgba(255,255,255,0.08)" />
            <stop offset="100%" stopColor="rgba(0,0,0,0.16)" />
          </linearGradient>
        </defs>
        <g clipPath={`url(#${uid}-clip)`}>
          <rect width="64" height="64" fill={`url(#${uid}-body)`} />
          <g fill="none" stroke={`url(#${uid}-rim)`} strokeWidth="2.6">{shapeNode}</g>
          <motion.g style={{ x: eyeX, y: eyeY }}>
            <motion.g
              style={{ transformOrigin: `32px ${cy}px` }}
              animate={{ scaleY: blinking ? 0.14 : 1 }}
              transition={reducedMotion ? SILAN_TRANSITION_INSTANT : { duration: 0.08 }}
            >
              {renderTrackedEyes(spec.eyes, state, cy, glaze.eye, glaze.catch, targetEyeX, targetEyeY)}
            </motion.g>
          </motion.g>
        </g>
      </svg>
    </motion.div>
  );
}

export function AgentTotemVsOpenBotAvatar({
  displayMode = "ab",
  viewport = "desktop",
  notify,
}: AgentTotemVsOpenBotAvatarProps) {
  const reducedMotion = useSilanReducedMotion();
  const [seed, setSeed] = useState<SeedOption>("研究助手");
  const [state, setState] = useState<LabAvatarState>("idle");
  const [sizeStr, setSizeStr] = useState<SizeOption>("72");
  const [syncDiscreteGaze, setSyncDiscreteGaze] = useState(true);
  const [pointer, setPointer] = useState({ x: 0, y: 0, active: false });

  const size = Number(sizeStr);
  const resolved = useMemo(() => resolveTotemSpec(seed), [seed]);
  const discreteGaze: TotemGazeId = !syncDiscreteGaze
    ? "center"
    : pointer.x < -0.26
      ? "left"
      : pointer.x > 0.26
        ? "right"
        : "center";
  const mappedTotemState = TOTEM_STATE_MAP[state];

  const handlePointer = useCallback((e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1));
    const y = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1));
    setPointer({ x, y, active: true });
  }, []);

  const fmt = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}`;
  const showA = displayMode === "ab" || displayMode === "a";
  const showB = displayMode === "ab" || displayMode === "b";
  const isMobile = viewport === "mobile";

  const paneA = (
    <section className="mat-card flex flex-col gap-3.5 rounded-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge tone="neutral" mono className="font-normal">A · 现行</Badge>
            <h3 className="text-base font-medium text-ink">Silan AgentTotem</h3>
          </div>
          <p className="text-meta leading-ui text-ink-3">
            <span className="font-mono font-normal text-ink-2">@silan/ui/brand</span> · 1,152 种无嘴瓷石组合，纯 CSS 零常驻 JS 消耗
          </p>
        </div>
        <Badge tone="neutral" mono className="font-normal">gaze: {discreteGaze}</Badge>
      </div>
      <div className="studio-stage-grid flex min-h-40 flex-col items-center justify-center gap-3 rounded-row border border-line p-5">
        <AgentTotem
          seed={seed}
          spec={{ gaze: discreteGaze }}
          size={size}
          state={mappedTotemState}
          className={reducedMotion ? "silan-reduced" : undefined}
        />
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <Badge tone="neutral">{TOTEM_SHAPES[resolved.shape].zh}</Badge>
          <Badge tone="neutral">{TOTEM_GLAZES[resolved.glaze].zh}</Badge>
          <Badge tone="neutral">{TOTEM_EYES[resolved.eyes].zh}</Badge>
          <Badge tone="neutral">{TOTEM_GAZES[discreteGaze].zh}</Badge>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5 text-meta text-ink-3">
        <span>
          映射原生状态：
          <span className="ml-1 font-mono font-normal text-ink-2">
            {state === mappedTotemState ? mappedTotemState : `${state} -> ${mappedTotemState}`}
          </span>
        </span>
        <span className="font-mono font-normal">3 档离散视线</span>
      </div>
    </section>
  );

  const paneB = (
    <section className="mat-card flex flex-col gap-3.5 rounded-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge tone="accent" mono className="font-normal">B · 候选</Badge>
            <h3 className="text-base font-medium text-ink">MIT open-bot-avatar 追视风格</h3>
          </div>
          <p className="text-meta leading-ui text-ink-3">
            同源无嘴瓷釉 + 2D 弹簧连续追视与微倾头感（<span className="font-mono font-normal text-ink-2">motion/react</span>），零霓虹发光
          </p>
        </div>
        <Badge tone={reducedMotion ? "amber" : "accent"} mono className="font-normal">
          {reducedMotion ? "reduced" : "spring 2D"}
        </Badge>
      </div>
      <div className="studio-stage-grid flex min-h-40 flex-col items-center justify-center gap-3 rounded-row border border-line p-5">
        <OpenBotPorcelainAvatar seed={seed} size={size} state={state} lookX={pointer.x} lookY={pointer.y} />
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <Badge tone="accent">{STATE_LABELS[state]}</Badge>
          <Badge tone="neutral" mono className="font-normal">x:{fmt(pointer.x)} y:{fmt(pointer.y)}</Badge>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5 text-meta text-ink-3">
        <span>原生 4 态无嘴表达：<span className="ml-1 font-mono font-normal text-ink-2">{state}</span></span>
        <span className="font-mono font-normal">{reducedMotion ? "已自动降级静止" : "实时阻尼追视"}</span>
      </div>
    </section>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="mat-card-subtle flex flex-col gap-3 rounded-card p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-meta font-medium text-ink-2">种子角色</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {SEED_OPTIONS.map((item) => (
                <Button key={item} size="xs" variant={seed === item ? "primary" : "secondary"} onClick={() => setSeed(item)}>
                  {item}
                </Button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-meta font-medium text-ink-2">尺寸</span>
            <SegmentedControl options={SIZE_OPTIONS} value={sizeStr} onChange={setSizeStr} labels={SIZE_LABELS} />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-meta font-medium text-ink-2">同步状态</span>
            <SegmentedControl options={STATE_OPTIONS} value={state} onChange={setState} labels={STATE_LABELS} />
          </div>
          <label className="flex items-center gap-2 text-meta text-ink-2">
            <span>A 侧同步离散视线</span>
            <Switch checked={syncDiscreteGaze} onChange={setSyncDiscreteGaze} label="A 侧同步离散视线" />
          </label>
        </div>
      </div>

      <div className="mat-card rounded-card p-3.5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-ui font-medium text-ink">
            <Compass size={15} className="text-accent" />
            <span>实时追视测试板</span>
            <span className="text-meta font-normal text-ink-3">在下方滑动指针或点选方位，直接感受离散视线与连续弹簧追视的差异</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {AIM_PRESETS.map((p) => (
              <Button key={p.label} size="xs" variant="quiet" onClick={() => setPointer({ x: p.x, y: p.y, active: true })}>
                {p.label}
              </Button>
            ))}
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                setPointer({ x: 0, y: 0, active: false });
                notify?.("已将双侧视线归中");
              }}
            >
              <ArrowCounterClockwise size={12} />
              <span>归中</span>
            </Button>
          </div>
        </div>

        <div
          onPointerMove={handlePointer}
          onPointerDown={handlePointer}
          onPointerLeave={() => setPointer((prev) => ({ ...prev, active: false }))}
          className="studio-stage-grid relative h-24 w-full cursor-crosshair select-none overflow-hidden rounded-row border border-line-strong touch-none"
          aria-label="追视指针互动区域"
        >
          <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-line" />
          <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-line" />
          <div
            className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-accent bg-accent-tint"
            style={{ left: `${((pointer.x + 1) / 2) * 100}%`, top: `${((pointer.y + 1) / 2) * 100}%` }}
          />
          <div className="pointer-events-none absolute bottom-2 left-2.5 flex items-center gap-1.5 text-micro text-ink-3">
            <Eye size={12} className="text-accent" />
            <span className="font-mono font-normal">pointer ({fmt(pointer.x)}, {fmt(pointer.y)})</span>
          </div>
          <div className="pointer-events-none absolute right-2.5 bottom-2 text-micro text-ink-3">
            {pointer.active ? "正在实时追视" : "移入指针或点击预设方位"}
          </div>
        </div>
      </div>

      <div className={cn("grid gap-4", !isMobile && displayMode === "ab" ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1")}>
        {showA && (isMobile ? <div className="studio-mobile-bezel mx-auto p-3">{paneA}</div> : paneA)}
        {showB && (isMobile ? <div className="studio-mobile-bezel mx-auto p-3">{paneB}</div> : paneB)}
      </div>
    </div>
  );
}
