import BoopFace from "boopface/lite";
import {
  SILAN_BOT_PRESETS,
  readBotTokenColor,
  resolveSilanBotEyeColor,
  type SilanBotShape,
} from "./botPresets.ts";
import {
  clamp,
  clamp01,
  deriveVelvetPalette,
  getVelvetTiles,
  type VelvetPalette,
} from "./velvetProcedural.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const VELVET_MODES = new Set(["velvet-flocked", "velvet-silk", "velvet-3d"]);
const REST_LIGHT = Object.freeze({ x: -0.58, y: -0.56 });
const MICRO_OPTICAL_THRESHOLD_PX = 36;

interface VelvetRig {
  readonly coreGrad: SVGElement;
  readonly napGrad: SVGElement;
  readonly shadeGrad: SVGElement;
  readonly rimDirGrad: SVGElement;
  readonly rimTipGrad: SVGElement;
  readonly fuzzGrad: SVGElement;
  readonly eyeGrad: SVGElement;
  readonly fiberPat: SVGElement;
  readonly fiberImg: SVGElement;
  readonly rimBroadBlur: SVGElement;
  readonly rimFineBlur: SVGElement;
  readonly fuzzDisp: SVGElement;
  readonly fuzzBlur: SVGElement;
  readonly eyeDilate: SVGElement;
  readonly eyeShadowBlur: SVGElement;
  readonly eyeShadowOff: SVGElement;
  readonly eyeShadowFlood: SVGElement;
  readonly eyeLipOff: SVGElement;
  readonly eyeLipFlood: SVGElement;
  readonly outerFuzzGroup: SVGGElement;
  readonly bodyGroup: SVGGElement;
  readonly rimBroadUse: SVGElement;
  readonly rimFineUse: SVGElement;
  readonly fiberOverlayUse: SVGElement;
  readonly fiberSoftUse: SVGElement;
  readonly rimSparkleUse: SVGElement;
  lastSig: string;
  lastLx?: number;
  lastLy?: number;
}

export interface VelvetBoopElement extends HTMLElement {
  _head?: SVGElement | null;
  _skinName?: string | null;
  _skinAttributeApplied?: string | null;
  _skinShown?: string | null;
  _skinLight?: { x: number; y: number };
  _skinFixedLight?: { x: number; y: number } | null;
  _velvetRig?: VelvetRig | null;
  _velvetPalette?: VelvetPalette | null;
  _pointer?: { active?: boolean; influence?: number; lastMove?: number; x?: number; y?: number };
  _pointerFollowEnabled?: boolean;
  _view3d?: boolean;
  _viewWanted?: string;
  _view3dState?: { host?: HTMLElement & { shadowRoot?: ShadowRoot | null } } | null;
  _isReducedMotion?: () => boolean;
  _resumeFrames?: () => void;
  _applyColor?: (value: string) => void;
  _draw?: (...args: unknown[]) => unknown;
  setSkin?: (value?: string | null) => VelvetBoopElement;
  getSkin?: () => string | null;
  setView?: (view: "2d" | "3d") => VelvetBoopElement;
  setHeadShape?: (shape: string, options?: Record<string, number>) => VelvetBoopElement;
  setHeadRoundness?: (roundness: number) => VelvetBoopElement;
  setPointerFollow?: (enabled: boolean) => VelvetBoopElement;
  setIdleGaze?: (enabled: boolean) => VelvetBoopElement;
  play?: (action: string) => VelvetBoopElement;
  reset?: () => VelvetBoopElement;
  stopWaiting?: () => VelvetBoopElement;
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  parent?: Element | null,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "xlink:href") node.setAttributeNS(XLINK_NS, "xlink:href", String(v));
    else node.setAttribute(k, String(v));
  }
  parent?.append(node);
  return node;
}

function setStops(grad: Element, stops: ReadonlyArray<readonly [string, string, number?]>): void {
  while (grad.firstChild) grad.removeChild(grad.firstChild);
  for (const [offset, color, opacity = 1] of stops) {
    createSvgEl("stop", { offset, "stop-color": color, "stop-opacity": opacity }, grad);
  }
}

function maskEyelids(instance: VelvetBoopElement): void {
  const root = instance.shadowRoot;
  const defs = root?.querySelector("defs");
  if (!root || !defs) return;
  for (const side of ["left", "right"] as const) {
    const eye = root.getElementById(`${side}Eye`);
    const lids = root.getElementById(`${side}Top`)?.parentElement;
    if (!eye || !lids || lids.parentElement?.tagName === "mask") continue;
    const mask = createSvgEl(
      "mask",
      {
        id: `skin-${side}-lids`,
        maskUnits: "userSpaceOnUse",
        maskContentUnits: "userSpaceOnUse",
        x: -180,
        y: -240,
        width: 360,
        height: 480,
      },
      defs,
    );
    createSvgEl("rect", { x: -180, y: -240, width: 360, height: 480, fill: "#fff" }, mask);
    for (const lid of Array.from(lids.children)) {
      if ("style" in lid && lid.style && typeof lid.style === "object") {
        (lid as SVGElement).style.fill = "#000";
      }
    }
    mask.append(lids);
    const paint = createSvgEl("g", { mask: `url(#skin-${side}-lids)` });
    paint.append(...Array.from(eye.children));
    eye.append(paint);
  }
}

function getEffectiveSize(instance: VelvetBoopElement): number {
  const attrSize = Number.parseFloat(instance.getAttribute("size") ?? "");
  if (Number.isFinite(attrSize) && attrSize > 0) return attrSize;
  const rectW = instance.getBoundingClientRect?.().width ?? 0;
  return rectW > 0 ? rectW : 44;
}

function normalizeVelvetSkin(value: string | null | undefined): string | null {
  const s = String(value ?? "").trim().toLowerCase();
  if (!s || s === "none" || s === "flat") return null;
  if (VELVET_MODES.has(s)) return s;
  return null;
}

function ensureVelvetRig(instance: VelvetBoopElement): VelvetRig | null {
  if (instance._velvetRig) return instance._velvetRig;
  if (typeof document === "undefined") return null;
  const root = instance.shadowRoot;
  const svg = root?.querySelector("svg");
  const defs = svg?.querySelector("defs");
  const head = root?.getElementById("head");
  if (!root || !svg || !defs || !head || typeof head.before !== "function" || typeof head.after !== "function") {
    return null;
  }

  maskEyelids(instance);

  const tiles = getVelvetTiles();
  const shapeAttrs = {
    href: "#headShape",
    transform: head.getAttribute("transform") || "translate(7.2 7.2) scale(.94)",
  };

  const coreGrad = createSvgEl("radialGradient", { id: "velvet-core", cx: "0.56", cy: "0.56", r: "0.68", fx: "0.54", fy: "0.54" }, defs);
  const napGrad = createSvgEl("radialGradient", { id: "velvet-nap-light", cx: "0.32", cy: "0.26", r: "0.72" }, defs);
  const shadeGrad = createSvgEl("linearGradient", { id: "velvet-shade", x1: "0.18", y1: "0.12", x2: "0.86", y2: "0.94" }, defs);
  const rimDirGrad = createSvgEl("linearGradient", { id: "velvet-rim-dir", x1: "0.08", y1: "0.06", x2: "0.92", y2: "0.94" }, defs);
  const rimTipGrad = createSvgEl("linearGradient", { id: "velvet-rim-tip", x1: "0.06", y1: "0.04", x2: "0.94", y2: "0.96" }, defs);
  const fuzzGrad = createSvgEl("linearGradient", { id: "velvet-fuzz-grad", x1: "0.06", y1: "0.04", x2: "0.94", y2: "0.96" }, defs);
  const eyeGrad = createSvgEl("radialGradient", { id: "velvet-eye-porcelain", cx: "0.38", cy: "0.30", r: "0.82" }, defs);

  const fiberPat = createSvgEl("pattern", { id: "velvet-fiber-pat", width: "92", height: "92", patternUnits: "userSpaceOnUse" }, defs);
  const fiberImg = createSvgEl("image", { width: "92", height: "92", preserveAspectRatio: "none", href: tiles.flocked }, fiberPat);

  const sparklePat = createSvgEl("pattern", { id: "velvet-sparkle-pat", width: "78", height: "78", patternUnits: "userSpaceOnUse" }, defs);
  createSvgEl("image", { width: "78", height: "78", preserveAspectRatio: "none", href: tiles.sparkle }, sparklePat);

  const rimBroadFilter = createSvgEl("filter", { id: "velvet-rim-blur-broad", x: "-35%", y: "-35%", width: "170%", height: "170%", "color-interpolation-filters": "sRGB" }, defs);
  const rimBroadBlur = createSvgEl("feGaussianBlur", { stdDeviation: "9.5" }, rimBroadFilter);

  const rimFineFilter = createSvgEl("filter", { id: "velvet-rim-blur-fine", x: "-25%", y: "-25%", width: "150%", height: "150%", "color-interpolation-filters": "sRGB" }, defs);
  const rimFineBlur = createSvgEl("feGaussianBlur", { stdDeviation: "2.2" }, rimFineFilter);

  const fuzzFilter = createSvgEl("filter", { id: "velvet-fuzz-filter", x: "-18%", y: "-18%", width: "136%", height: "136%", "color-interpolation-filters": "sRGB" }, defs);
  createSvgEl("feTurbulence", { type: "fractalNoise", baseFrequency: "0.68 0.72", numOctaves: "3", seed: "11", result: "fuzzNoise" }, fuzzFilter);
  const fuzzDisp = createSvgEl("feDisplacementMap", { in: "SourceGraphic", in2: "fuzzNoise", scale: "3.4", xChannelSelector: "R", yChannelSelector: "G", result: "fuzzed" }, fuzzFilter);
  const fuzzBlur = createSvgEl("feGaussianBlur", { in: "fuzzed", stdDeviation: "0.42" }, fuzzFilter);

  const eyeRecessFilter = createSvgEl("filter", { id: "velvet-eye-recess", x: "-55%", y: "-55%", width: "210%", height: "210%", "color-interpolation-filters": "sRGB" }, defs);
  const eyeDilate = createSvgEl("feMorphology", { in: "SourceAlpha", operator: "dilate", radius: "1.12", result: "socketRim" }, eyeRecessFilter);
  const eyeShadowBlur = createSvgEl("feGaussianBlur", { in: "socketRim", stdDeviation: "1.65", result: "socketSoft" }, eyeRecessFilter);
  const eyeShadowOff = createSvgEl("feOffset", { in: "socketSoft", dx: "0.8", dy: "1.4", result: "socketOff" }, eyeRecessFilter);
  const eyeShadowFlood = createSvgEl("feFlood", { "flood-color": "#050914", "flood-opacity": "0.66", result: "socketColor" }, eyeRecessFilter);
  createSvgEl("feComposite", { in: "socketColor", in2: "socketOff", operator: "in", result: "socketShadow" }, eyeRecessFilter);
  const eyeLipOff = createSvgEl("feOffset", { in: "SourceAlpha", dx: "-0.8", dy: "-1.1", result: "lipShift" }, eyeRecessFilter);
  createSvgEl("feGaussianBlur", { in: "lipShift", stdDeviation: "1.4", result: "lipSoft" }, eyeRecessFilter);
  const eyeLipFlood = createSvgEl("feFlood", { "flood-color": "#dce6ff", "flood-opacity": "0.20", result: "lipColor" }, eyeRecessFilter);
  createSvgEl("feComposite", { in: "lipColor", in2: "lipSoft", operator: "in", result: "lipGlow" }, eyeRecessFilter);
  const eyeMerge = createSvgEl("feMerge", {}, eyeRecessFilter);
  createSvgEl("feMergeNode", { in: "lipGlow" }, eyeMerge);
  createSvgEl("feMergeNode", { in: "socketShadow" }, eyeMerge);
  createSvgEl("feMergeNode", { in: "SourceGraphic" }, eyeMerge);

  const rimSparkleMask = createSvgEl("mask", { id: "velvet-rim-sparkle-mask", maskUnits: "userSpaceOnUse", x: "0", y: "0", width: "240", height: "240" }, defs);
  createSvgEl("rect", { x: "0", y: "0", width: "240", height: "240", fill: "#000" }, rimSparkleMask);
  createSvgEl("use", { ...shapeAttrs, fill: "none", stroke: "#fff", "stroke-width": "44", filter: "url(#velvet-rim-blur-broad)" }, rimSparkleMask);

  const outerFuzzGroup = createSvgEl("g", { id: "velvet-outer-fuzz", "pointer-events": "none", "aria-hidden": "true" });
  createSvgEl("use", { ...shapeAttrs, fill: "none", stroke: "url(#velvet-fuzz-grad)", "stroke-width": "3.8", "stroke-linejoin": "round", filter: "url(#velvet-fuzz-filter)", opacity: "0.82" }, outerFuzzGroup);
  createSvgEl("use", { ...shapeAttrs, fill: "none", stroke: "url(#velvet-rim-tip)", "stroke-width": "1.8", "stroke-linejoin": "round", filter: "url(#velvet-fuzz-filter)", opacity: "0.44" }, outerFuzzGroup);
  head.before(outerFuzzGroup);

  const bodyGroup = createSvgEl("g", {
    id: "velvet-layers",
    "clip-path": "url(#headClip)",
    "pointer-events": "none",
    "aria-hidden": "true",
    style: "isolation:isolate",
  });
  createSvgEl("use", { ...shapeAttrs, fill: "url(#velvet-core)" }, bodyGroup);
  createSvgEl("use", { ...shapeAttrs, fill: "url(#velvet-nap-light)", opacity: "0.88" }, bodyGroup);
  createSvgEl("use", { ...shapeAttrs, fill: "url(#velvet-shade)", opacity: "0.72" }, bodyGroup);
  const rimBroadUse = createSvgEl("use", { ...shapeAttrs, fill: "none", stroke: "url(#velvet-rim-dir)", "stroke-width": "38", "stroke-linejoin": "round", filter: "url(#velvet-rim-blur-broad)", opacity: "0.95" }, bodyGroup);
  const rimFineUse = createSvgEl("use", { ...shapeAttrs, fill: "none", stroke: "url(#velvet-rim-tip)", "stroke-width": "8.5", "stroke-linejoin": "round", filter: "url(#velvet-rim-blur-fine)", opacity: "0.78" }, bodyGroup);
  const fiberOverlayUse = createSvgEl("use", { ...shapeAttrs, fill: "url(#velvet-fiber-pat)", style: "mix-blend-mode:overlay", opacity: "0.56" }, bodyGroup);
  const fiberSoftUse = createSvgEl("use", { ...shapeAttrs, fill: "url(#velvet-fiber-pat)", style: "mix-blend-mode:soft-light", opacity: "0.36" }, bodyGroup);
  const rimSparkleUse = createSvgEl("use", { ...shapeAttrs, fill: "url(#velvet-sparkle-pat)", mask: "url(#velvet-rim-sparkle-mask)", style: "mix-blend-mode:screen", opacity: "0.44" }, bodyGroup);
  head.after(bodyGroup);

  instance._velvetRig = {
    coreGrad,
    napGrad,
    shadeGrad,
    rimDirGrad,
    rimTipGrad,
    fuzzGrad,
    eyeGrad,
    fiberPat,
    fiberImg,
    rimBroadBlur,
    rimFineBlur,
    fuzzDisp,
    fuzzBlur,
    eyeDilate,
    eyeShadowBlur,
    eyeShadowOff,
    eyeShadowFlood,
    eyeLipOff,
    eyeLipFlood,
    outerFuzzGroup,
    bodyGroup,
    rimBroadUse,
    rimFineUse,
    fiberOverlayUse,
    fiberSoftUse,
    rimSparkleUse,
    lastSig: "",
  };
  return instance._velvetRig;
}

function setEyeMaterialAttrs(instance: VelvetBoopElement, velvetOn: boolean): void {
  const root = instance.shadowRoot;
  if (!root) return;
  const eyeFill = velvetOn ? "url(#velvet-eye-porcelain)" : resolveSilanBotEyeColor();
  for (const id of ["leftBase", "rightBase", "leftInputBase", "rightInputBase"]) {
    const n = root.getElementById(id);
    if (n && n.getAttribute("fill") !== eyeFill) n.setAttribute("fill", eyeFill);
  }
  for (const id of ["leftEye", "rightEye"]) {
    const g = root.getElementById(id);
    if (!g) continue;
    if (velvetOn) {
      if (g.getAttribute("filter") !== "url(#velvet-eye-recess)") {
        g.setAttribute("filter", "url(#velvet-eye-recess)");
      }
    } else if (g.hasAttribute("filter")) {
      g.removeAttribute("filter");
    }
  }
}

function applyVelvetLight(instance: VelvetBoopElement, lx: number, ly: number, force = false): void {
  const rig = instance._velvetRig;
  if (!rig || !instance._skinShown) return;
  if (!force && rig.lastLx !== undefined && rig.lastLy !== undefined && Math.abs(rig.lastLx - lx) < 0.002 && Math.abs(rig.lastLy - ly) < 0.002) {
    return;
  }
  rig.lastLx = lx;
  rig.lastLy = ly;

  const coreCx = (0.5 - lx * 0.14).toFixed(3);
  const coreCy = (0.5 - ly * 0.14).toFixed(3);
  rig.coreGrad.setAttribute("cx", coreCx);
  rig.coreGrad.setAttribute("cy", coreCy);
  rig.coreGrad.setAttribute("fx", coreCx);
  rig.coreGrad.setAttribute("fy", coreCy);

  rig.napGrad.setAttribute("cx", (0.5 + lx * 0.3).toFixed(3));
  rig.napGrad.setAttribute("cy", (0.5 + ly * 0.3).toFixed(3));

  const len = Math.max(0.25, Math.hypot(lx, ly));
  const ux = lx / len;
  const uy = ly / len;
  const x1 = (0.5 + ux * 0.46).toFixed(3);
  const y1 = (0.5 + uy * 0.46).toFixed(3);
  const x2 = (0.5 - ux * 0.46).toFixed(3);
  const y2 = (0.5 - uy * 0.46).toFixed(3);

  for (const g of [rig.rimDirGrad, rig.rimTipGrad, rig.fuzzGrad, rig.shadeGrad]) {
    g.setAttribute("x1", x1);
    g.setAttribute("y1", y1);
    g.setAttribute("x2", x2);
    g.setAttribute("y2", y2);
  }

  rig.eyeShadowOff.setAttribute("dx", (-lx * 1.4).toFixed(2));
  rig.eyeShadowOff.setAttribute("dy", (-ly * 1.4 + 0.6).toFixed(2));
  rig.eyeLipOff.setAttribute("dx", (lx * 1.0).toFixed(2));
  rig.eyeLipOff.setAttribute("dy", (ly * 1.0 - 0.3).toFixed(2));
}

function updateVelvetAppearance(instance: VelvetBoopElement): void {
  const mode = instance._skinName ?? normalizeVelvetSkin(instance.getAttribute("skin"));
  const defaultCore = readBotTokenColor(
    SILAN_BOT_PRESETS.core.colorToken,
    SILAN_BOT_PRESETS.core.color,
  );
  const color = instance.getAttribute("color") || defaultCore;
  const size = getEffectiveSize(instance);
  const is3d = String(instance.getAttribute("view") || instance._viewWanted || "2d").toLowerCase() === "3d";
  const isMicro = size <= MICRO_OPTICAL_THRESHOLD_PX;
  const sig = `${mode || "flat"}|${color}|${isMicro ? "micro" : "macro"}|${is3d ? "3d" : "2d"}`;

  if (!mode) {
    const rig = instance._velvetRig;
    if (rig && rig.lastSig !== sig) {
      rig.outerFuzzGroup.style.display = "none";
      rig.bodyGroup.style.display = "none";
      setEyeMaterialAttrs(instance, false);
      instance._head?.setAttribute("fill", color);
      rig.lastSig = sig;
    } else if (!rig) {
      instance._head?.setAttribute("fill", color);
      setEyeMaterialAttrs(instance, false);
    }
    instance._skinShown = null;
    return;
  }

  const rig = ensureVelvetRig(instance);
  if (!rig) return;
  if (rig.lastSig === sig) {
    if (instance._head?.getAttribute("fill") !== "url(#velvet-core)") {
      instance._head?.setAttribute("fill", "url(#velvet-core)");
    }
    return;
  }

  const pal = deriveVelvetPalette(color);
  const tiles = getVelvetTiles();
  const isFlocked = mode === "velvet-flocked";
  const isSilk = mode === "velvet-silk";

  setStops(rig.coreGrad, [
    ["0%", pal.coreDeep, 1],
    ["52%", pal.midBody, 1],
    ["82%", pal.base, 1],
    ["100%", pal.napLuster, 1],
  ]);

  setStops(rig.napGrad, [
    ["0%", pal.napLuster, isSilk ? 0.5 : 0.4],
    ["48%", pal.napLuster, isSilk ? 0.16 : 0.12],
    ["100%", pal.napLuster, 0],
  ]);

  setStops(rig.shadeGrad, [
    ["0%", pal.coreAbyss, 0],
    ["56%", pal.coreAbyss, 0],
    ["84%", pal.coreAbyss, pal.isVeryDark ? 0.4 : 0.3],
    ["100%", pal.coreAbyss, pal.isVeryDark ? 0.66 : 0.54],
  ]);

  const rimPeak = isSilk ? 0.94 : 0.9;
  const rimMidOp = pal.isVeryDark ? 0.38 : 0.32;
  const rimBackOp = pal.isVeryDark ? 0.62 : 0.48;
  setStops(rig.rimDirGrad, [
    ["0%", pal.rimTip, rimPeak],
    ["26%", pal.rimSheen, rimPeak * 0.85],
    ["52%", pal.napLuster, rimMidOp],
    ["78%", pal.rimBounce, rimBackOp * 0.78],
    ["100%", pal.rimSheen, rimBackOp],
  ]);

  const tipPeak = pal.isVeryDark ? 0.92 : isSilk ? 0.86 : 0.8;
  const tipBack = pal.isVeryDark ? 0.56 : 0.38;
  setStops(rig.rimTipGrad, [
    ["0%", pal.rimTip, tipPeak],
    ["34%", pal.rimSheen, tipPeak * 0.64],
    ["68%", pal.rimBounce, tipBack * 0.68],
    ["100%", pal.rimSheen, tipBack],
  ]);

  setStops(rig.fuzzGrad, [
    ["0%", pal.rimTip, 0.92],
    ["38%", pal.fuzzEdge, 0.82],
    ["75%", pal.base, 0.78],
    ["100%", pal.rimBounce, 0.84],
  ]);

  const eyeTintMid = resolveSilanBotEyeColor();
  setStops(rig.eyeGrad, [
    ["0%", "#FFFFFF", 1],
    ["64%", eyeTintMid, 1],
    ["88%", "#F0F4FC", 1],
    ["100%", pal.eyeTintEdge, 1],
  ]);

  const tileUrl = isSilk ? tiles.silk : tiles.flocked;
  rig.fiberImg.setAttribute("href", tileUrl);
  const tileSize = isMicro ? 116 : isSilk ? 84 : 88;
  rig.fiberPat.setAttribute("width", String(tileSize));
  rig.fiberPat.setAttribute("height", String(tileSize));
  rig.fiberImg.setAttribute("width", String(tileSize));
  rig.fiberImg.setAttribute("height", String(tileSize));

  rig.rimBroadUse.setAttribute("stroke-width", isMicro ? "46" : isSilk ? "40" : "38");
  rig.rimBroadBlur.setAttribute("stdDeviation", isMicro ? "10.5" : isSilk ? "10.5" : "9.2");
  rig.rimFineUse.setAttribute("stroke-width", isMicro ? "11.5" : isSilk ? "7.8" : "8.8");
  rig.rimFineBlur.setAttribute("stdDeviation", isMicro ? "2.4" : isSilk ? "2.0" : "2.3");
  rig.rimFineUse.setAttribute("opacity", isMicro ? "0.88" : isSilk ? "0.82" : "0.78");

  if (isFlocked) {
    rig.fiberOverlayUse.setAttribute("opacity", isMicro ? "0.32" : pal.isVeryDark ? "0.68" : "0.56");
    rig.fiberSoftUse.setAttribute("opacity", isMicro ? "0.20" : pal.isVeryDark ? "0.48" : "0.36");
    rig.rimSparkleUse.setAttribute("opacity", isMicro ? "0.20" : pal.isVeryDark ? "0.58" : "0.44");
  } else if (isSilk) {
    rig.fiberOverlayUse.setAttribute("opacity", isMicro ? "0.18" : pal.isVeryDark ? "0.38" : "0.30");
    rig.fiberSoftUse.setAttribute("opacity", isMicro ? "0.12" : pal.isVeryDark ? "0.24" : "0.18");
    rig.rimSparkleUse.setAttribute("opacity", isMicro ? "0.14" : pal.isVeryDark ? "0.34" : "0.24");
  } else {
    rig.fiberOverlayUse.setAttribute("opacity", isMicro ? "0.28" : pal.isVeryDark ? "0.60" : "0.50");
    rig.fiberSoftUse.setAttribute("opacity", isMicro ? "0.18" : pal.isVeryDark ? "0.40" : "0.32");
    rig.rimSparkleUse.setAttribute("opacity", isMicro ? "0.16" : pal.isVeryDark ? "0.50" : "0.38");
  }

  // Crisp optical silhouette at <= 36px (no outer fuzz blur halo on small icons)
  const showOuterFuzz = isFlocked && !isMicro && !is3d;
  rig.outerFuzzGroup.style.display = showOuterFuzz ? "" : "none";
  if (showOuterFuzz) {
    rig.fuzzDisp.setAttribute("scale", "3.4");
    rig.fuzzBlur.setAttribute("stdDeviation", "0.42");
  }

  rig.eyeShadowFlood.setAttribute("flood-color", pal.socketDark);
  rig.eyeShadowFlood.setAttribute("flood-opacity", isMicro ? "0.54" : pal.isVeryDark ? "0.82" : "0.66");
  rig.eyeDilate.setAttribute("radius", isMicro ? "0.85" : "1.12");
  rig.eyeShadowBlur.setAttribute("stdDeviation", isMicro ? "1.0" : "1.65");
  rig.eyeLipFlood.setAttribute("flood-color", pal.rimSheen);
  rig.eyeLipFlood.setAttribute("flood-opacity", isMicro ? "0.10" : pal.isVeryDark ? "0.28" : "0.20");

  rig.bodyGroup.style.display = "";
  instance._head?.setAttribute("fill", "url(#velvet-core)");
  setEyeMaterialAttrs(instance, true);

  rig.lastSig = sig;
  instance._skinShown = mode;
  instance._velvetPalette = pal;
  applyVelvetLight(
    instance,
    instance._skinLight?.x ?? REST_LIGHT.x,
    instance._skinLight?.y ?? REST_LIGHT.y,
    true,
  );
}

function updateVelvetLight(instance: VelvetBoopElement): void {
  if (!instance._skinShown) return;
  const pointer = instance._pointer;
  const reduced = instance._isReducedMotion?.() ?? false;
  const follows =
    instance._pointerFollowEnabled !== false &&
    !reduced &&
    Boolean(pointer?.active) &&
    (pointer?.lastMove ?? 0) > 0;
  const pull = follows ? Math.pow(clamp01(pointer?.influence ?? 0), 0.72) : 0;
  const fixed = instance._skinFixedLight;
  const tx = fixed
    ? fixed.x
    : REST_LIGHT.x + (clamp((pointer?.x ?? 0) / 48, -1, 1) - REST_LIGHT.x) * pull;
  const ty = fixed
    ? fixed.y
    : REST_LIGHT.y + (clamp((pointer?.y ?? 0) / 34, -1, 1) - REST_LIGHT.y) * pull;
  const light = (instance._skinLight ??= { x: REST_LIGHT.x, y: REST_LIGHT.y });
  if (reduced) {
    light.x = tx;
    light.y = ty;
  } else {
    light.x += ((Number.isFinite(tx) ? tx : REST_LIGHT.x) - light.x) * 0.16;
    light.y += ((Number.isFinite(ty) ? ty : REST_LIGHT.y) - light.y) * 0.16;
  }
  applyVelvetLight(instance, light.x, light.y);
}

function upgrade3dVelvetWall(instance: VelvetBoopElement): void {
  if (!instance._view3d || !instance._skinShown || !instance._velvetPalette) return;
  const root = instance._view3dState?.host?.shadowRoot;
  if (!root) return;
  const wallGrad = root.getElementById("wall-paint");
  if (!wallGrad) return;
  const pal = instance._velvetPalette;
  const tag = `${pal.base}|${instance._skinShown}`;
  if (wallGrad.getAttribute("data-velvet-wall") === tag) return;
  wallGrad.setAttribute("data-velvet-wall", tag);
  wallGrad.setAttribute("x1", "0.06");
  wallGrad.setAttribute("y1", "0.04");
  wallGrad.setAttribute("x2", "0.88");
  wallGrad.setAttribute("y2", "0.96");
  setStops(wallGrad, [
    ["0%", pal.rimBounce, 1],
    ["26%", pal.midBody, 1],
    ["65%", pal.coreDeep, 1],
    ["100%", pal.coreAbyss, 1],
  ]);
}

let velvetInstalled = false;

export function ensureVelvetBoopInstalled(): void {
  if (velvetInstalled || typeof BoopFace !== "function" || !BoopFace.prototype) return;
  velvetInstalled = true;

  const proto = BoopFace.prototype as unknown as VelvetBoopElement & {
    _applySkinAttribute?: () => void;
    _skinKeepsEyes?: () => boolean;
  };
  const baseApplyColor = proto._applyColor;
  const baseDraw = proto._draw;

  proto.setSkin = function (this: VelvetBoopElement, value: string | null = null): VelvetBoopElement {
    const mode = normalizeVelvetSkin(value);
    this._skinName = mode;
    if (mode) this.setAttribute("skin", mode);
    else this.removeAttribute("skin");
    updateVelvetAppearance(this);
    this._resumeFrames?.();
    return this;
  };

  proto.getSkin = function (this: VelvetBoopElement): string | null {
    if (this._skinName !== undefined) return this._skinName;
    return normalizeVelvetSkin(this.getAttribute("skin"));
  };

  proto._applySkinAttribute = function (this: VelvetBoopElement): void {
    const raw = this.getAttribute("skin");
    this._skinAttributeApplied = raw;
    this._skinName = normalizeVelvetSkin(raw);
    updateVelvetAppearance(this);
    this._resumeFrames?.();
  };

  proto._skinKeepsEyes = function (): boolean {
    return false;
  };

  if (typeof baseApplyColor === "function") {
    proto._applyColor = function (this: VelvetBoopElement, value: string): void {
      baseApplyColor.call(this, value);
      if (this._skinName || normalizeVelvetSkin(this.getAttribute("skin"))) {
        updateVelvetAppearance(this);
      }
    };
  }

  if (typeof baseDraw === "function") {
    proto._draw = function (this: VelvetBoopElement, ...args: unknown[]): unknown {
      const result = baseDraw.apply(this, args);
      updateVelvetAppearance(this);
      updateVelvetLight(this);
      upgrade3dVelvetWall(this);
      return result;
    };
  }
}

export function applySilanBotShape(el: VelvetBoopElement, shape: SilanBotShape): void {
  // Enforce antenna-free invariant before & after shape transitions
  el.setAttribute("antenna", "false");
  if (typeof el.setHeadShape !== "function") return;
  try {
    if (shape === "flower") {
      el.setHeadShape("flower", { petals: 5 });
    } else if (shape === "circle") {
      el.setHeadShape("original");
      el.setHeadRoundness?.(100);
    } else if (shape === "squircle") {
      el.setHeadShape("original");
      el.setHeadRoundness?.(54);
    } else if (shape === "cloud") {
      el.setHeadShape("cloud");
    } else if (shape === "drop") {
      el.setHeadShape("water");
    } else if (shape === "hexagon") {
      el.setHeadShape("polygon", { sides: 6 });
    }
  } catch {
    // Graceful fallback in non-upgraded test/SSR DOM environments
  }
  el.setAttribute("antenna", "false");
}
