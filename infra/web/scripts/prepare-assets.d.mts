export function parseWranglerJsonc(raw: string): Record<string, unknown>;

export function validateHeadersContent(raw: string): void;

export interface StageHostedWebAssetsOptions {
  readonly sourceDir?: string;
  readonly outDir?: string;
  readonly headersFile?: string;
  readonly env?: "preview" | "production";
}

export interface StageHostedWebAssetsSummary {
  readonly ok: true;
  readonly environment: "preview" | "production";
  readonly sourceDir: string;
  readonly outDir: string;
  readonly stagedFileCount: number;
  readonly immutableAssetCount: number;
  readonly headersStaged: true;
  readonly indexSha256: string;
}

export function stageHostedWebAssets(
  options?: StageHostedWebAssetsOptions,
): StageHostedWebAssetsSummary;
