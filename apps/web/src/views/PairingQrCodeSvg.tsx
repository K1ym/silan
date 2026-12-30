import { useMemo } from "react";

// ============================================================================
// Pure TypeScript ISO/IEC 18004 QR Code Encoder (Byte Mode · ECC Level M)
// Zero external dependencies so apps/web stays strictly within Gate v2 bounds.
// Supports Versions 1..15 (up to 412 UTF-8 bytes) with full Reed-Solomon GF(256),
// alignment/timing/format/version bits, and standard 8-mask penalty selection.
// ============================================================================

interface QrVersionSpec {
  readonly version: number;
  readonly ecPerBlock: number;
  readonly g1Blocks: number;
  readonly g1Data: number;
  readonly g2Blocks: number;
  readonly g2Data: number;
  readonly align: readonly number[];
}

const QR_LEVEL_M_VERSIONS: readonly QrVersionSpec[] = [
  { version: 1, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, align: [] },
  { version: 2, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  { version: 3, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  { version: 4, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  { version: 5, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  { version: 6, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  { version: 7, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  { version: 8, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, align: [6, 24, 42] },
  { version: 9, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 26, 46] },
  { version: 10, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, align: [6, 28, 50] },
  { version: 11, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, align: [6, 30, 54] },
  { version: 12, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 32, 58] },
  { version: 13, ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38, align: [6, 34, 62] },
  { version: 14, ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41, align: [6, 26, 46, 66] },
  { version: 15, ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42, align: [6, 26, 48, 70] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsComputeRemainder(data: readonly number[], degree: number): number[] {
  const gen = new Uint8Array(degree + 1);
  gen[0] = 1;
  for (let i = 0; i < degree; i++) {
    const factor = GF_EXP[i]!;
    for (let j = i + 1; j >= 1; j--) {
      gen[j] = gen[j]! ^ gfMul(gen[j - 1]!, factor);
    }
  }
  const rem = new Uint8Array(degree);
  for (const byte of data) {
    const lead = byte ^ rem[0]!;
    for (let j = 0; j < degree - 1; j++) {
      rem[j] = rem[j + 1]! ^ gfMul(gen[j + 1]!, lead);
    }
    rem[degree - 1] = gfMul(gen[degree]!, lead);
  }
  return Array.from(rem);
}

function computeFormatBits(mask: number): number {
  // ECC Level M = 00 (2 bits) << 3 | mask (3 bits)
  const data = mask & 7;
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >>> bit) & 1) rem ^= 0x537 << (bit - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let bit = 17; bit >= 12; bit--) {
    if ((rem >>> bit) & 1) rem ^= 0x1f25 << (bit - 12);
  }
  return (version << 12) | rem;
}

function maskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function computePenalty(grid: readonly Uint8Array[], size: number): number {
  let penalty = 0;
  let darkCount = 0;
  // N1: adjacent same-color runs in rows & cols
  for (let r = 0; r < size; r++) {
    let runColor = grid[r]![0]!;
    let runLen = 1;
    darkCount += runColor;
    for (let c = 1; c < size; c++) {
      const cur = grid[r]![c]!;
      darkCount += cur;
      if (cur === runColor) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = cur;
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < size; c++) {
    let runColor = grid[0]![c]!;
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const cur = grid[r]![c]!;
      if (cur === runColor) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = cur;
        runLen = 1;
      }
    }
  }
  // N2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r]![c]!;
      if (v === grid[r]![c + 1]! && v === grid[r + 1]![c]! && v === grid[r + 1]![c + 1]!) {
        penalty += 3;
      }
    }
  }
  // N4: balance of dark modules around 50%
  const percent = (darkCount * 100) / (size * size);
  penalty += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return penalty;
}

export interface EncodedQrMatrix {
  readonly version: number;
  readonly moduleCount: number;
  readonly gridSize: number;
  readonly border: number;
  readonly modules: readonly Uint8Array[];
  readonly pathData: string;
}

export function encodeQrMatrix(value: string, border = 3): EncodedQrMatrix {
  const bytes = new TextEncoder().encode(value);
  const spec = QR_LEVEL_M_VERSIONS.find((v) => {
    const capacity = v.g1Blocks * v.g1Data + v.g2Blocks * v.g2Data;
    const headerBits = 4 + (v.version <= 9 ? 8 : 16);
    return headerBits + bytes.length * 8 <= capacity * 8;
  });
  if (!spec) {
    throw new Error("QR payload exceeds Version 15 Level M capacity");
  }

  const totalDataCw = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalDataCw * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]!;
    dataCw.push(byte);
  }
  const padBytes = [0xec, 0x11];
  for (let p = 0; dataCw.length < totalDataCw; p++) {
    dataCw.push(padBytes[p % 2]!);
  }

  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const blk = dataCw.slice(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const blk = dataCw.slice(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, spec.ecPerBlock));
  }

  const finalBytes: number[] = [];
  const maxBlockLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxBlockLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalBytes.push(blk[i]!);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) finalBytes.push(blk[i]!);
  }

  const size = 17 + 4 * spec.version;
  const base = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    base[r]![c] = dark ? 1 : 0;
    isFunc[r]![c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (tr: number, tc: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFunc(tr + dr, tc + dc, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const align = spec.align;
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === align.length - 1) ||
        (i === align.length - 1 && j === 0);
      if (isCorner) continue;
      const cr = align[i]!;
      const cc = align[j]!;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // Dark module & reserve format info positions
  setFunc(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, false);
  for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, false);

  // Version info for versions >= 7
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  // Place data + ECC bits in zigzag strips
  let bitIdx = 0;
  const totalBits = finalBytes.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc[r]![c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (finalBytes[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1;
        }
        base[r]![c] = bit;
        bitIdx += 1;
      }
    }
  }

  const applyFormat = (grid: Uint8Array[], mask: number) => {
    const fBits = computeFormatBits(mask);
    for (let i = 0; i <= 5; i++) grid[8]![i] = (fBits >>> (14 - i)) & 1;
    grid[8]![7] = (fBits >>> 8) & 1;
    grid[8]![8] = (fBits >>> 7) & 1;
    grid[7]![8] = (fBits >>> 6) & 1;
    for (let i = 9; i < 15; i++) grid[14 - i]![8] = (fBits >>> (14 - i)) & 1;
    for (let i = 0; i < 8; i++) grid[8]![size - 1 - i] = (fBits >>> i) & 1;
    for (let i = 0; i < 7; i++) grid[size - 1 - i]![8] = (fBits >>> (14 - i)) & 1;
    grid[size - 8]![8] = 1;
  };

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid = base;
  for (let mask = 0; mask < 8; mask++) {
    const cand = base.map((row, r) => {
      const out = new Uint8Array(row);
      for (let c = 0; c < size; c++) {
        if (!isFunc[r]![c] && maskCondition(mask, r, c)) {
          out[c] = out[c]! ^ 1;
        }
      }
      return out;
    });
    applyFormat(cand, mask);
    const p = computePenalty(cand, size);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
      bestGrid = cand;
    }
  }
  void bestMask;

  const rects: string[] = [];
  for (let y = 0; y < size; y++) {
    const row = bestGrid[y]!;
    let runStart = -1;
    for (let x = 0; x <= size; x++) {
      const dark = x < size && row[x] === 1;
      if (dark && runStart === -1) {
        runStart = x;
      } else if (!dark && runStart !== -1) {
        const w = x - runStart;
        rects.push(`M${runStart + border} ${y + border}h${w}v1H${runStart + border}z`);
        runStart = -1;
      }
    }
  }

  return {
    version: spec.version,
    moduleCount: size,
    gridSize: size + border * 2,
    border,
    modules: bestGrid,
    pathData: rects.join(""),
  };
}

export interface PairingQrCodeSvgProps {
  readonly value: string;
  readonly size?: number;
  readonly ariaLabel?: string;
}

/**
 * Pure React vector QR code rendered with semantic `fill="currentColor"` on a clean
 * high-contrast frame with zero hardcoded hex colors or inline styles (Gate v2 compliant).
 */
export function PairingQrCodeSvg({
  value,
  size = 148,
  ariaLabel = "Silan 输入法扫码配对二维码",
}: PairingQrCodeSvgProps) {
  const qr = useMemo(() => {
    try {
      return encodeQrMatrix(value, 3);
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) {
    return (
      <div className="inline-flex items-center justify-center rounded-control border border-hairline bg-surface px-3 py-4 text-micro text-ink-muted shrink-0">
        配对链接过长，请直接复制下方链接
      </div>
    );
  }

  return (
    <div className="inline-flex items-center justify-center rounded-control border border-hairline bg-surface text-ink p-2 shrink-0">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${qr.gridSize} ${qr.gridSize}`}
        role="img"
        aria-label={ariaLabel}
        shapeRendering="crispEdges"
      >
        <path d={qr.pathData} fill="currentColor" />
      </svg>
    </div>
  );
}
