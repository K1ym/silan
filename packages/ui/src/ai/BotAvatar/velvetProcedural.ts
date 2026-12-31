export interface VelvetPalette {
  readonly base: string;
  readonly coreDeep: string;
  readonly coreAbyss: string;
  readonly midBody: string;
  readonly napLuster: string;
  readonly rimSheen: string;
  readonly rimBounce: string;
  readonly rimTip: string;
  readonly fuzzEdge: string;
  readonly socketDark: string;
  readonly eyeTintEdge: string;
  readonly isVeryDark: boolean;
}

export interface VelvetTiles {
  readonly flocked: string;
  readonly silk: string;
  readonly sparkle: string;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
export const clamp01 = (v: number): number => clamp(v, 0, 1);

function parseColorToRgb(color: string): [number, number, number] {
  const trimmed = color.trim();
  const hexMatch = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (hexMatch?.[1]) {
    let s = hexMatch[1];
    if (s.length === 3) {
      s = `${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`;
    }
    return [
      Number.parseInt(s.slice(0, 2), 16),
      Number.parseInt(s.slice(2, 4), 16),
      Number.parseInt(s.slice(4, 6), 16),
    ];
  }
  const rgbMatch = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)/i.exec(
    trimmed,
  );
  if (rgbMatch?.[1] && rgbMatch[2] && rgbMatch[3]) {
    return [
      clamp(Math.round(Number(rgbMatch[1])), 0, 255),
      clamp(Math.round(Number(rgbMatch[2])), 0, 255),
      clamp(Math.round(Number(rgbMatch[3])), 0, 255),
    ];
  }
  return [22, 76, 224];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 1) + 1) % 1;
  const sn = clamp01(s);
  const ln = clamp01(l);
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return [v, v, v];
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (tIn: number): number => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(hn + 1 / 3) * 255),
    Math.round(hue2rgb(hn) * 255),
    Math.round(hue2rgb(hn - 1 / 3) * 255),
  ];
}

function rgbHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b]
    .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

export function deriveVelvetPalette(color: string): VelvetPalette {
  const baseRgb = parseColorToRgb(color);
  const [h, s, l] = rgbToHsl(baseRgb[0], baseRgb[1], baseRgb[2]);
  const isVeryDark = l < 0.21;

  const coreDeep = rgbHex(
    hslToRgb(
      h,
      clamp01(isVeryDark ? s * 1.15 : s * 1.14),
      isVeryDark ? clamp(l * 0.44, 0.035, 0.095) : clamp(l * 0.56, 0.08, 0.34),
    ),
  );
  const coreAbyss = rgbHex(
    hslToRgb(
      h,
      clamp01(s * 1.1),
      isVeryDark ? clamp(l * 0.26, 0.02, 0.06) : clamp(l * 0.34, 0.04, 0.2),
    ),
  );
  const midBody = rgbHex(
    hslToRgb(
      h,
      clamp01(s * 1.04),
      isVeryDark ? clamp(l * 0.86, 0.07, 0.17) : clamp(l * 0.84, 0.16, 0.44),
    ),
  );
  const napLuster = rgbHex(
    hslToRgb(
      h,
      clamp01(isVeryDark ? Math.max(s * 0.76, 0.09) : s * 0.9),
      isVeryDark ? clamp(l + 0.21, 0.3, 0.42) : clamp(l + (1 - l) * 0.26, 0.4, 0.7),
    ),
  );
  const rimRawRgb = hslToRgb(
    h,
    clamp01(isVeryDark ? Math.max(s * 0.68, 0.08) : s * 0.8),
    isVeryDark ? clamp(l + 0.38, 0.48, 0.6) : clamp(l + (1 - l) * 0.48, 0.62, 0.82),
  );
  const rimSheen = rgbHex(mixRgb(rimRawRgb, [244, 248, 255], isVeryDark ? 0.26 : 0.28));
  const rimBounce = rgbHex(
    hslToRgb(
      h,
      clamp01(isVeryDark ? Math.max(s * 0.68, 0.07) : s * 0.78),
      isVeryDark ? clamp(l + 0.26, 0.36, 0.47) : clamp(l + (1 - l) * 0.3, 0.46, 0.7),
    ),
  );
  const rimTip = rgbHex(mixRgb(rimRawRgb, [255, 255, 255], isVeryDark ? 0.44 : 0.48));
  const fuzzEdge = rgbHex(mixRgb(baseRgb, [244, 247, 255], isVeryDark ? 0.28 : 0.24));
  const socketDark = rgbHex(
    hslToRgb(h, clamp01(s * 1.15), isVeryDark ? 0.015 : clamp(l * 0.2, 0.025, 0.12)),
  );
  const eyeTintEdge = rgbHex(mixRgb([228, 234, 246], baseRgb, 0.08));

  return {
    base: rgbHex(baseRgb),
    coreDeep,
    coreAbyss,
    midBody,
    napLuster,
    rimSheen,
    rimBounce,
    rimTip,
    fuzzEdge,
    socketDark,
    eyeTintEdge,
    isVeryDark,
  };
}

let cachedTiles: VelvetTiles | null = null;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildSmoothCloudField(size: number, gridN: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  const grid = new Float32Array(gridN * gridN);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  const sample = (gx: number, gy: number): number => {
    const x0 = ((Math.floor(gx) % gridN) + gridN) % gridN;
    const y0 = ((Math.floor(gy) % gridN) + gridN) % gridN;
    const x1 = (x0 + 1) % gridN;
    const y1 = (y0 + 1) % gridN;
    const fx = gx - Math.floor(gx);
    const fy = gy - Math.floor(gy);
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const v00 = grid[y0 * gridN + x0] ?? 0.5;
    const v10 = grid[y0 * gridN + x1] ?? 0.5;
    const v01 = grid[y1 * gridN + x0] ?? 0.5;
    const v11 = grid[y1 * gridN + x1] ?? 0.5;
    return (v00 * (1 - ux) + v10 * ux) * (1 - uy) + (v01 * (1 - ux) + v11 * ux) * uy;
  };
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n1 = sample((x / size) * gridN, (y / size) * gridN);
      const n2 = sample((x / size) * gridN * 2, (y / size) * gridN * 2);
      out[y * size + x] = n1 * 0.68 + n2 * 0.32;
    }
  }
  return out;
}

function generateVelvetTile(opts: {
  readonly size: number;
  readonly fibers: number;
  readonly lenMin: number;
  readonly lenMax: number;
  readonly widthMin: number;
  readonly widthMax: number;
  readonly cloudAmp: number;
  readonly cloudGrid: number;
  readonly jitterAmp: number;
  readonly fiberAlpha: number;
  readonly angleSpread: number;
  readonly specks: number;
  readonly speckAlpha: number;
  readonly seed: number;
}): string {
  if (typeof document === "undefined") return "";
  try {
    const canvas = document.createElement("canvas");
    canvas.width = opts.size;
    canvas.height = opts.size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";

    const img = ctx.createImageData(opts.size, opts.size);
    const cloud = buildSmoothCloudField(opts.size, opts.cloudGrid, opts.seed + 17);
    const rand = mulberry32(opts.seed);
    for (let i = 0; i < opts.size * opts.size; i++) {
      const c = ((cloud[i] ?? 0.5) - 0.5) * 2 * opts.cloudAmp;
      const micro = (rand() - 0.5) * opts.jitterAmp;
      const v = clamp(Math.round(128 + c + micro), 0, 255);
      const p = i * 4;
      img.data[p] = v;
      img.data[p + 1] = v;
      img.data[p + 2] = v;
      img.data[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);

    ctx.lineCap = "round";
    const twoPi = Math.PI * 2;
    for (let i = 0; i < opts.fibers; i++) {
      const x = rand() * opts.size;
      const y = rand() * opts.size;
      const flowAngle =
        -0.52 +
        0.3 * Math.sin((twoPi * x) / opts.size + 0.6) +
        0.24 * Math.cos((twoPi * y) / opts.size - 0.3) +
        (rand() - 0.5) * opts.angleSpread;
      const len = opts.lenMin + rand() * (opts.lenMax - opts.lenMin);
      const dx = Math.cos(flowAngle) * len;
      const dy = Math.sin(flowAngle) * len;
      const bright = rand() > 0.48;
      const a = (0.35 + rand() * 0.65) * opts.fiberAlpha;
      ctx.strokeStyle = bright
        ? `rgba(252,253,255,${a.toFixed(3)})`
        : `rgba(8,10,16,${(a * 1.02).toFixed(3)})`;
      ctx.lineWidth = opts.widthMin + rand() * (opts.widthMax - opts.widthMin);

      for (let ox = -1; ox <= 1; ox++) {
        const px = x + ox * opts.size;
        if (px + len < -2 || px - len > opts.size + 2) continue;
        for (let oy = -1; oy <= 1; oy++) {
          const py = y + oy * opts.size;
          if (py + len < -2 || py - len > opts.size + 2) continue;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + dx, py + dy);
          ctx.stroke();
        }
      }
    }

    for (let i = 0; i < opts.specks; i++) {
      const x = rand() * opts.size;
      const y = rand() * opts.size;
      const r = 0.35 + rand() * 0.42;
      const bright = rand() > 0.47;
      const a = (0.3 + rand() * 0.7) * opts.speckAlpha;
      ctx.fillStyle = bright
        ? `rgba(255,255,255,${a.toFixed(3)})`
        : `rgba(6,8,14,${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, twoPi);
      ctx.fill();
    }

    return canvas.toDataURL("image/png");
  } catch {
    return "";
  }
}

function generateRimSparkleTile(size = 128, seed = 409): string {
  if (typeof document === "undefined") return "";
  try {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";

    const rand = mulberry32(seed);
    const twoPi = Math.PI * 2;
    ctx.lineCap = "round";
    for (let i = 0; i < 2200; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const ang = -0.45 + (rand() - 0.5) * 1.4;
      const len = 1.1 + rand() * 2.4;
      const a = 0.08 + rand() * 0.28;
      ctx.strokeStyle = `rgba(255,255,255,${a.toFixed(3)})`;
      ctx.lineWidth = 0.55 + rand() * 0.65;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      ctx.stroke();
    }
    for (let i = 0; i < 1400; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 0.4 + rand() * 0.6;
      ctx.fillStyle = `rgba(255,255,255,${(0.1 + rand() * 0.28).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, twoPi);
      ctx.fill();
    }
    return canvas.toDataURL("image/png");
  } catch {
    return "";
  }
}

export function getVelvetTiles(): VelvetTiles {
  if (cachedTiles) return cachedTiles;
  cachedTiles = {
    flocked: generateVelvetTile({
      size: 160,
      fibers: 6400,
      lenMin: 2.2,
      lenMax: 5.2,
      widthMin: 0.48,
      widthMax: 0.88,
      cloudAmp: 24,
      cloudGrid: 4,
      jitterAmp: 7,
      fiberAlpha: 0.28,
      angleSpread: 0.56,
      specks: 2600,
      speckAlpha: 0.17,
      seed: 137,
    }),
    silk: generateVelvetTile({
      size: 160,
      fibers: 5000,
      lenMin: 3.8,
      lenMax: 8.2,
      widthMin: 0.42,
      widthMax: 0.72,
      cloudAmp: 15,
      cloudGrid: 4,
      jitterAmp: 4,
      fiberAlpha: 0.18,
      angleSpread: 0.34,
      specks: 1200,
      speckAlpha: 0.1,
      seed: 293,
    }),
    sparkle: generateRimSparkleTile(128, 409),
  };
  return cachedTiles;
}
