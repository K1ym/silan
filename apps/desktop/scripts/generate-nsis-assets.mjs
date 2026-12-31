#!/usr/bin/env node
/**
 * Reproducible zero-dependency generator for Silan Windows NSIS 24-bit uncompressed BMP graphics.
 *
 * Aligns with `DESIGN.md` (Craft Luminous Neutral `#FFFFFF` / `#F4F4F5` × Velvet Forget-Me-Not `#164CE0` / `#123EC2` / `#12151F`):
 *   - `apps/desktop/src-tauri/nsis/header.bmp`  (150×57, 24-bit BI_RGB)
 *   - `apps/desktop/src-tauri/nsis/sidebar.bmp` (164×314, 24-bit BI_RGB)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const NSIS_DIR = path.resolve(__dirname, "..", "src-tauri", "nsis");
export const HEADER_BMP_PATH = path.join(NSIS_DIR, "header.bmp");
export const SIDEBAR_BMP_PATH = path.join(NSIS_DIR, "sidebar.bmp");

export const HEADER_DIMENSIONS = Object.freeze({ width: 150, height: 57 });
export const SIDEBAR_DIMENSIONS = Object.freeze({ width: 164, height: 314 });

const BMP_FILE_HEADER_BYTES = 14;
const DIB_BITMAPINFOHEADER_BYTES = 40;
const PIXEL_DATA_OFFSET = BMP_FILE_HEADER_BYTES + DIB_BITMAPINFOHEADER_BYTES; // 54

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mixRgb(c0, c1, t) {
  const k = clamp01(t);
  return [
    lerp(c0[0], c1[0], k),
    lerp(c0[1], c1[1], k),
    lerp(c0[2], c1[2], k),
  ];
}

function blendOver(bg, fg, alpha) {
  return mixRgb(bg, fg, clamp01(alpha));
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const outX = Math.max(qx, 0);
  const outY = Math.max(qy, 0);
  return Math.hypot(outX, outY) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdCapsule(px, py, ax, ay, bx, by, radius) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h) - radius;
}

/**
 * Renders the Silan Canon C-B Velvet Forget-Me-Not quarter-petal geometric emblem inside
 * normalized emblem coordinates `u, v in [0, 1]`.
 */
function sampleSilanEmblem(u, v, bgColor) {
  const dSquircle = sdRoundedBox(u, v, 0.5, 0.5, 0.5, 0.5, 0.225);
  if (dSquircle > 0.03) return bgColor;

  const squircleCov = 1 - smoothstep(-0.012, 0.012, dSquircle);
  const diag = clamp01(0.12 + 0.52 * u + 0.48 * v);
  let tile = mixRgb([0x2f, 0x6b, 0xff], [0x16, 0x4c, 0xe0], smoothstep(0.0, 0.55, diag));
  tile = mixRgb(tile, [0x0e, 0x31, 0x9e], smoothstep(0.45, 1.0, diag));

  // Subtle caustic glow near lower-right quarter focal anchor
  const causticDist = Math.hypot(u - 0.72, v - 0.72);
  const caustic = (1 - smoothstep(0.0, 0.52, causticDist)) * 0.28;
  tile = blendOver(tile, [0x88, 0xca, 0xff], caustic);

  // Lower-left ice-cobalt forget-me-not petal lobe
  const dLowerPetal = Math.min(
    sdCapsule(u, v, 0.36, 0.86, 0.67, 0.59, 0.135),
    sdCapsule(u, v, 0.54, 0.86, 0.79, 0.78, 0.12),
  );
  const lowerCov = 1 - smoothstep(-0.012, 0.012, dLowerPetal);
  tile = blendOver(tile, [0xd6, 0xeb, 0xff], lowerCov * 0.64);

  // Upper-right crisp pure-white forget-me-not primary petal lobe
  const dUpperPetal = Math.min(
    sdCapsule(u, v, 0.85, 0.37, 0.64, 0.61, 0.135),
    sdCapsule(u, v, 0.66, 0.60, 0.85, 0.75, 0.125),
  );
  const upperCov = 1 - smoothstep(-0.012, 0.012, dUpperPetal);
  tile = blendOver(tile, [0xff, 0xff, 0xff], upperCov * 0.95);

  // Whisper 1px inner border highlight
  const ringCov =
    (1 - smoothstep(-0.01, 0.01, Math.abs(dSquircle + 0.025) - 0.008)) * 0.2;
  tile = blendOver(tile, [0xff, 0xff, 0xff], ringCov);

  return blendOver(bgColor, tile, squircleCov);
}

/**
 * Encodes an uncompressed 24-bit BGR bottom-up Windows `BITMAPINFOHEADER` BMP buffer.
 * `pixelSampler(x, y)` receives top-down pixel coordinates `(0..width-1, 0..height-1)` and returns `[r, g, b]`.
 */
export function encodeBmp24(width, height, pixelSampler) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`InvalidBmpDimensions: ${width}x${height}`);
  }
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const imageByteSize = rowStride * height;
  const fileByteSize = PIXEL_DATA_OFFSET + imageByteSize;
  const buf = Buffer.alloc(fileByteSize, 0);

  // 14-byte BITMAPFILEHEADER
  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(fileByteSize, 2);
  buf.writeUInt16LE(0, 6);
  buf.writeUInt16LE(0, 8);
  buf.writeUInt32LE(PIXEL_DATA_OFFSET, 10);

  // 40-byte BITMAPINFOHEADER
  buf.writeUInt32LE(DIB_BITMAPINFOHEADER_BYTES, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive => standard bottom-up scanlines for Win32 LoadImage / NSIS
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // 24-bit uncompressed BGR
  buf.writeUInt32LE(0, 30); // BI_RGB (0 = uncompressed)
  buf.writeUInt32LE(imageByteSize, 34);
  buf.writeInt32LE(2835, 38); // 72 DPI horizontal
  buf.writeInt32LE(2835, 42); // 72 DPI vertical
  buf.writeUInt32LE(0, 46);
  buf.writeUInt32LE(0, 50);

  // 4×4 supersampled pixel rasterization written bottom-up
  const subOffsets = [0.125, 0.375, 0.625, 0.875];
  for (let y = 0; y < height; y++) {
    const bmpRow = height - 1 - y;
    const rowOffset = PIXEL_DATA_OFFSET + bmpRow * rowStride;
    for (let x = 0; x < width; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      for (const sy of subOffsets) {
        for (const sx of subOffsets) {
          const [r, g, b] = pixelSampler(x + sx, y + sy);
          rAcc += r;
          gAcc += g;
          bAcc += b;
        }
      }
      const rByte = Math.round(Math.min(255, Math.max(0, rAcc / 16)));
      const gByte = Math.round(Math.min(255, Math.max(0, gAcc / 16)));
      const bByte = Math.round(Math.min(255, Math.max(0, bAcc / 16)));
      const pxOffset = rowOffset + x * 3;
      buf[pxOffset] = bByte;
      buf[pxOffset + 1] = gByte;
      buf[pxOffset + 2] = rByte;
    }
  }

  return buf;
}

/**
 * Generates `header.bmp` (`150×57`):
 * Luminous Neutral pure white paper (`#FFFFFF`) with a 1px whisper bottom rule (`#EAEAEE`)
 * and a right-aligned 33×33 Velvet Forget-Me-Not geometric emblem.
 */
export function generateHeaderBmpBuffer() {
  const { width, height } = HEADER_DIMENSIONS;
  const emblemSize = 33;
  const emblemX0 = width - emblemSize - 14; // right-aligned with 14px breathing margin
  const emblemY0 = (height - emblemSize) / 2;

  return encodeBmp24(width, height, (x, y) => {
    // Luminous paper surface (#FFFFFF) with 1px bottom hairline (#EAEAEE)
    let color = y >= height - 1 ? [0xea, 0xea, 0xee] : [0xff, 0xff, 0xff];

    const u = (x - emblemX0) / emblemSize;
    const v = (y - emblemY0) / emblemSize;
    if (u >= -0.05 && u <= 1.05 && v >= -0.05 && v <= 1.05) {
      color = sampleSilanEmblem(u, v, color);
    }
    return color;
  });
}

/**
 * Generates `sidebar.bmp` (`164×314`):
 * Calm editorial Velvet Cobalt × Deep Sapphire studio composition (`#12151F` → `#123EC2` → `#164CE0`)
 * with a crisp 1px right paper-divider rule, whisper architectural frame, and upper-left emblem anchor.
 */
export function generateSidebarBmpBuffer() {
  const { width, height } = SIDEBAR_DIMENSIONS;
  const emblemSize = 44;
  const emblemX0 = 24;
  const emblemY0 = 28;

  return encodeBmp24(width, height, (x, y) => {
    if (x >= width - 1) {
      return [0xe5, 0xe7, 0xef];
    }

    const nx = x / width;
    const ny = y / height;

    // Restrained vertical & diagonal sapphire-to-velvet-cobalt studio field
    const verticalMix = smoothstep(0.0, 0.92, ny);
    let color = mixRgb([0x16, 0x4c, 0xe0], [0x12, 0x15, 0x1f], verticalMix * 0.84);

    // Gentle museum light lift in the upper-right studio quadrant
    const lightDist = Math.hypot(nx - 0.82, ny - 0.14);
    const museumLift = (1 - smoothstep(0.0, 0.85, lightDist)) * 0.24;
    color = blendOver(color, [0x2f, 0x6b, 0xff], museumLift);

    // Architectural 1px inset hairline frame (16px 4/8pt grid inset)
    const inFrameX = x >= 16 && x < width - 16;
    const inFrameY = y >= 16 && y < height - 16;
    const onFrameBorder =
      (inFrameX && (Math.floor(y) === 16 || Math.floor(y) === height - 17)) ||
      (inFrameY && (Math.floor(x) === 16 || Math.floor(x) === width - 17));
    if (onFrameBorder) {
      color = blendOver(color, [0xff, 0xff, 0xff], 0.11);
    }

    // Upper-left Silan geometric emblem
    const u = (x - emblemX0) / emblemSize;
    const v = (y - emblemY0) / emblemSize;
    if (u >= -0.05 && u <= 1.05 && v >= -0.05 && v <= 1.05) {
      color = sampleSilanEmblem(u, v, color);
    }

    // Minimalist 24×2px ice-cobalt editorial horizon accent rule below emblem
    if (x >= 24 && x < 48 && y >= 86 && y < 88) {
      color = blendOver(color, [0xd6, 0xeb, 0xff], 0.55);
    }

    return color;
  });
}

/**
 * Validates that `buf` is a genuine uncompressed 24-bit Windows `BITMAPINFOHEADER` BMP
 * matching exact `expectedWidth × expectedHeight`.
 */
export function parseAndValidateBmp24(buf, expectedWidth, expectedHeight) {
  if (!Buffer.isBuffer(buf) || buf.byteLength < PIXEL_DATA_OFFSET) {
    throw new Error("InvalidBmp: buffer shorter than 54-byte BMP header");
  }
  const magic = buf.toString("ascii", 0, 2);
  if (magic !== "BM") {
    throw new Error(`InvalidBmpMagic: expected 'BM', found '${magic}'`);
  }
  const fileSize = buf.readUInt32LE(2);
  const pixelOffset = buf.readUInt32LE(10);
  const dibSize = buf.readUInt32LE(14);
  const width = buf.readInt32LE(18);
  const height = buf.readInt32LE(22);
  const planes = buf.readUInt16LE(26);
  const bitCount = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  const rowStride = Math.ceil((expectedWidth * 3) / 4) * 4;
  const expectedFileSize = PIXEL_DATA_OFFSET + rowStride * expectedHeight;

  if (dibSize !== DIB_BITMAPINFOHEADER_BYTES || pixelOffset !== PIXEL_DATA_OFFSET) {
    throw new Error(`InvalidBmpHeaderLayout: dibSize=${dibSize}, pixelOffset=${pixelOffset}`);
  }
  if (width !== expectedWidth || height !== expectedHeight) {
    throw new Error(`InvalidBmpDimensions: expected ${expectedWidth}x${expectedHeight}, got ${width}x${height}`);
  }
  if (planes !== 1 || bitCount !== 24 || compression !== 0) {
    throw new Error(`InvalidBmpFormat: planes=${planes}, bitCount=${bitCount}, compression=${compression}`);
  }
  if (fileSize !== expectedFileSize || buf.byteLength !== expectedFileSize) {
    throw new Error(`InvalidBmpFileSize: expected ${expectedFileSize}, header=${fileSize}, actual=${buf.byteLength}`);
  }
  return { width, height, bitCount, compression, fileSize };
}

export function writeNsisAssets(outDir = NSIS_DIR) {
  fs.mkdirSync(outDir, { recursive: true });
  const headerBuf = generateHeaderBmpBuffer();
  const sidebarBuf = generateSidebarBmpBuffer();
  parseAndValidateBmp24(headerBuf, HEADER_DIMENSIONS.width, HEADER_DIMENSIONS.height);
  parseAndValidateBmp24(sidebarBuf, SIDEBAR_DIMENSIONS.width, SIDEBAR_DIMENSIONS.height);

  const headerPath = path.join(outDir, "header.bmp");
  const sidebarPath = path.join(outDir, "sidebar.bmp");
  fs.writeFileSync(headerPath, headerBuf);
  fs.writeFileSync(sidebarPath, sidebarBuf);
  return { headerPath, sidebarPath, headerBytes: headerBuf.byteLength, sidebarBytes: sidebarBuf.byteLength };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv.includes("--check");
  if (checkOnly) {
    const h = fs.readFileSync(HEADER_BMP_PATH);
    const s = fs.readFileSync(SIDEBAR_BMP_PATH);
    parseAndValidateBmp24(h, HEADER_DIMENSIONS.width, HEADER_DIMENSIONS.height);
    parseAndValidateBmp24(s, SIDEBAR_DIMENSIONS.width, SIDEBAR_DIMENSIONS.height);
    if (!h.equals(generateHeaderBmpBuffer()) || !s.equals(generateSidebarBmpBuffer())) {
      throw new Error("NsisAssetsOutOfSync: re-run node apps/desktop/scripts/generate-nsis-assets.mjs");
    }
    process.stdout.write(JSON.stringify({ ok: true, checked: true }) + "\n");
  } else {
    const res = writeNsisAssets();
    process.stdout.write(JSON.stringify({ ok: true, ...res }) + "\n");
  }
}
