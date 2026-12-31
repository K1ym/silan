export declare const DEFAULT_NODE24_VERSION: string;
export declare const DEFAULT_NODE_DIST_BASE_URL: string;

export interface DesktopTargetSpec {
  readonly target: string;
  readonly nodePlatform: string;
  readonly nodeArch: string;
  readonly archiveExt: "zip" | "tar.gz";
  readonly binaryName: string;
  readonly nodeBinaryRelPath: string;
  readonly isWindows: boolean;
}

export declare const SUPPORTED_DESKTOP_TARGETS: Readonly<Record<string, DesktopTargetSpec>>;

export declare function resolveTargetSpec(rawTarget?: string): DesktopTargetSpec;
export declare function validateNode24Version(raw: string): string;
export declare function validateDistBaseUrl(rawUrl?: string): string;

export interface NodeDistUrls {
  readonly nodeVersion: string;
  readonly stem: string;
  readonly archiveName: string;
  readonly archiveUrl: string;
  readonly shasumsUrl: string;
  readonly innerNodePath: string;
}

export declare function resolveNodeDistUrls(
  nodeVersion: string,
  targetSpec: DesktopTargetSpec,
  baseUrl?: string,
): NodeDistUrls;

export declare function parseNodeShasums256(text: string): Map<string, string>;
export declare function validateArchiveEntryPaths(entries: readonly string[]): void;
export declare function sha256Buffer(buf: Buffer): string;

export interface StageDesktopRuntimeOptions {
  readonly version: string;
  readonly target?: string;
  readonly nodeVersion?: string;
  readonly outDir?: string;
  readonly webDistDir?: string;
  readonly nodeBin?: string;
  readonly nodeCacheDir?: string;
  readonly nodeDistBaseUrl?: string;
  readonly skipWebBuild?: boolean;
  readonly skipNpmCi?: boolean;
  readonly dryRun?: boolean;
  readonly fetchFn?: typeof globalThis.fetch;
}

export interface StageDesktopRuntimeResult {
  readonly mode: "dry-run" | "stage";
  readonly runtimeVersion: string;
  readonly nodeVersion: string;
  readonly target: string;
  readonly outDir: string;
  readonly webDistDir: string;
  readonly nodeSource: string;
  readonly nodeShasumsUrl: string | null;
  readonly verified?: boolean;
  readonly manifest?: Record<string, unknown>;
}

export declare function stageDesktopRuntime(
  options: StageDesktopRuntimeOptions,
): Promise<StageDesktopRuntimeResult>;

export interface VerifyDesktopRuntimeLayoutResult {
  readonly ok: boolean;
  readonly outDir: string;
  readonly manifest?: Record<string, unknown>;
  readonly errors: string[];
}

export declare function verifyDesktopRuntimeLayout(
  outDir: string,
  expectedTarget?: string,
): VerifyDesktopRuntimeLayoutResult;
