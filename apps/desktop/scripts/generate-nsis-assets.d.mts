export const NSIS_DIR: string;
export const HEADER_BMP_PATH: string;
export const SIDEBAR_BMP_PATH: string;
export const HEADER_DIMENSIONS: Readonly<{ width: number; height: number }>;
export const SIDEBAR_DIMENSIONS: Readonly<{ width: number; height: number }>;

export function encodeBmp24(
  width: number,
  height: number,
  pixelSampler: (x: number, y: number) => readonly [number, number, number] | number[],
): Buffer;

export function generateHeaderBmpBuffer(): Buffer;
export function generateSidebarBmpBuffer(): Buffer;

export function parseAndValidateBmp24(
  buf: Buffer,
  expectedWidth: number,
  expectedHeight: number,
): {
  width: number;
  height: number;
  bitCount: number;
  compression: number;
  fileSize: number;
};

export function writeNsisAssets(outDir?: string): {
  headerPath: string;
  sidebarPath: string;
  headerBytes: number;
  sidebarBytes: number;
};
