export declare const DEFAULT_GITHUB_REPO: string;
export declare function readLauncherPackageMeta(): { name: string; version: string };
export declare function resolveRuntimeBaseDir(env?: NodeJS.ProcessEnv): string;
export declare function resolveReleaseBaseUrl(version: string, env?: NodeJS.ProcessEnv): string;
export declare function parseSha256Sums(text: string): Map<string, string>;
export declare function sha256File(filePath: string): string;
export declare function validateTarEntryPaths(entries: readonly string[]): void;
export declare function ensureVerifiedRuntime(options?: {
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof globalThis.fetch;
  meta?: { name: string; version: string };
}): Promise<{ runtimeDir: string; cliEntry: string; version: string; source: "env" | "cache" | "downloaded" }>;
export declare function runLauncherCli(
  argv: readonly string[],
  options?: {
    env?: NodeJS.ProcessEnv;
    fetchFn?: typeof globalThis.fetch;
    stdout?: { write: (chunk: string) => boolean };
    stderr?: { write: (chunk: string) => boolean };
  },
): Promise<number>;
