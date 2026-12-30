import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LocalPinningProxy,
  probeExecutableAvailable,
  type ExecutorIsolationLauncher,
  type ExecutorIsolationLaunchParams,
  type ExecutorIsolationLaunchResult,
} from "../../../../packages/ports/src/index.ts";
import {
  buildCliIsolationBwrapSpec,
  probeBwrapAvailableAsync,
} from "../../../../packages/sandbox/src/index.ts";

export class HardSandboxUnavailableError extends Error {
  readonly code = "HardSandboxUnavailable";
  readonly status = 503;
  constructor(message = "HardSandboxUnavailable: bwrap --unshare-all isolation is required but unavailable") {
    super(message);
    this.name = "HardSandboxUnavailableError";
  }
}

export interface DaemonExecutorIsolationLauncherOptions {
  readonly requireHardIsolation?: boolean;
  readonly bwrapBinary?: string;
  readonly silanDataDir?: string;
  readonly daemonHost?: string;
  readonly daemonPort?: number;
  readonly getDaemonPort?: () => number;
  readonly repoRoot?: string;
  readonly onEgressBlocked?: (ev: { harness: string; target: string; reason: string }) => void;
}

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SANDBOX_BRIDGE_ROOT = "/opt/silan-bridge";

/**
 * Rank-8 OS confinement launcher for all 4 external CLI harnesses (`codex`, `claude`, `pi` worker,
 * `acp`/`antigravity`) using `bwrap --unshare-all` (INCLUDING `--unshare-net`) + per-step `0600`
 * Unix-socket `LocalPinningProxy` with unconditional `(hostname, port)` allowlist (`<= 210 LOC`).
 */
export class DaemonExecutorIsolationLauncher implements ExecutorIsolationLauncher {
  readonly requireHardIsolation: boolean;
  private readonly bwrapBinary: string;
  private readonly silanDataDir?: string;
  private readonly daemonHost?: string;
  private readonly daemonPort?: number;
  private readonly getDaemonPort?: () => number;
  private readonly repoRoot: string;
  private readonly onEgressBlocked?: (ev: { harness: string; target: string; reason: string }) => void;

  constructor(opts: DaemonExecutorIsolationLauncherOptions = {}) {
    this.requireHardIsolation = opts.requireHardIsolation ?? true;
    this.bwrapBinary = opts.bwrapBinary ?? "bwrap";
    this.silanDataDir = opts.silanDataDir;
    this.daemonHost = opts.daemonHost;
    this.daemonPort = opts.daemonPort;
    this.getDaemonPort = opts.getDaemonPort;
    this.repoRoot = opts.repoRoot ?? DEFAULT_REPO_ROOT;
    this.onEgressBlocked = opts.onEgressBlocked;
  }

  async prepareLaunch(params: ExecutorIsolationLaunchParams): Promise<ExecutorIsolationLaunchResult> {
    if (params.signal.aborted) {
      throw new Error("ExecutorAborted: signal already aborted before launcher preparation");
    }
    const hasBwrap = await probeBwrapAvailableAsync(this.bwrapBinary);
    if (!hasBwrap && this.requireHardIsolation) {
      throw new HardSandboxUnavailableError();
    }

    const stepDir = fs.mkdtempSync(path.join(os.tmpdir(), `silan-cli-iso-${params.harness}-`));
    if (process.platform !== "win32") fs.chmodSync(stepDir, 0o700);
    const privateHome = path.join(stepDir, "home");
    fs.mkdirSync(privateHome, { recursive: true, mode: 0o700 });
    const egressSockPath = path.join(stepDir, "egress.sock");

    const effectiveDaemonPort = this.getDaemonPort?.() || this.daemonPort;
    const proxy = new LocalPinningProxy({
      daemonHost: this.daemonHost,
      daemonPort: effectiveDaemonPort || undefined,
      localAllowlist: params.allowLocalGatewayOrigins,
      allowedOrigins: params.allowedEgressOrigins ?? [],
      enforceBrowserFetchMetadata: false,
      onBlocked: (ev) => this.onEgressBlocked?.({ harness: params.harness, ...ev }),
    });

    const cleanupResources = async () => {
      await proxy.close().catch(() => {});
      try { fs.rmSync(stepDir, { recursive: true, force: true }); } catch { /* ignore */ }
    };

    try {
      await proxy.startOnUnixSocket(egressSockPath);
      const basicAuth = `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`, "utf8").toString("base64")}`;
      const nodeRealPath = fs.realpathSync(process.execPath);

      const onAbort = () => { proxy.destroyAllSockets(); };
      params.signal.addEventListener("abort", onAbort, { once: true });

      const cleanup = async () => {
        params.signal.removeEventListener("abort", onAbort);
        await cleanupResources();
      };

      if (!hasBwrap) {
        const shimHostPath = path.join(this.repoRoot, "apps/cli/src/sandbox-exec-shim.ts");
        const env: Record<string, string> = {
          PATH: `${path.dirname(nodeRealPath)}:/usr/local/bin:/usr/bin:/bin`,
          HOME: privateHome,
          TMPDIR: stepDir,
          XDG_CONFIG_HOME: path.join(privateHome, ".config"),
          XDG_DATA_HOME: path.join(privateHome, ".local/share"),
          XDG_CACHE_HOME: path.join(privateHome, ".cache"),
          SILAN_EGRESS_SOCK: egressSockPath,
          SILAN_EGRESS_PROXY_AUTH: basicAuth,
          NO_PROXY: "",
          no_proxy: "",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        };
        for (const [k, v] of Object.entries(params.env ?? {})) {
          if (typeof v !== "string") continue;
          const mapped = params.rwBindPaths?.find((b) => b.sandboxPath === v);
          env[k] = mapped ? mapped.hostPath : v;
        }
        return {
          command: nodeRealPath,
          args: [shimHostPath, "--", ...params.commandArgv],
          cwd: params.scratchCwd,
          env,
          isolationMode: "degraded-audit-only",
          bridgeRootInSandbox: this.repoRoot,
          mcpSocketInSandbox: params.mcpSocketPath,
          nodePathInSandbox: nodeRealPath,
          cleanup,
        };
      }

      const roBinds: Array<{ hostPath: string; sandboxPath?: string }> = [
        ...(params.roBindPaths ?? []),
      ];
      const bridgePieces = ["apps/cli/src", "config", "packages", "node_modules", "package.json"];
      for (const rel of bridgePieces) {
        const hostPath = path.join(this.repoRoot, rel);
        if (fs.existsSync(hostPath)) {
          roBinds.push({ hostPath, sandboxPath: path.join(SANDBOX_BRIDGE_ROOT, rel) });
        }
      }

      const cmd0 = params.commandArgv[0];
      const resolvedCmdArgv = [...params.commandArgv];
      if (cmd0 && cmd0 !== "node" && cmd0 !== nodeRealPath) {
        const probed = probeExecutableAvailable(cmd0);
        if (probed.available && probed.resolvedPath) {
          resolvedCmdArgv[0] = probed.resolvedPath;
          if (!probed.resolvedPath.startsWith("/usr/")) {
            const homeReal = fs.realpathSync(os.homedir());
            const binDir = path.dirname(probed.resolvedPath);
            const insideHomeOutsideNodeModules =
              (binDir === homeReal || binDir.startsWith(`${homeReal}${path.sep}`)) &&
              !binDir.split(path.sep).includes("node_modules");
            const mountHost = insideHomeOutsideNodeModules ? probed.resolvedPath : binDir;
            if (!roBinds.some((b) => path.resolve(b.hostPath) === path.resolve(mountHost))) {
              roBinds.push({ hostPath: mountHost, sandboxPath: mountHost });
            }
          }
        }
      }

      const shimInSandbox = path.join(SANDBOX_BRIDGE_ROOT, "apps/cli/src/sandbox-exec-shim.ts");
      const spec = buildCliIsolationBwrapSpec({
        scratchCwd: params.scratchCwd,
        privateHome,
        silanDataDir: this.silanDataDir,
        commandArgv: [nodeRealPath, shimInSandbox, "--", ...resolvedCmdArgv],
        nodeExecPath: nodeRealPath,
        roBindPaths: roBinds,
        rwBindPaths: params.rwBindPaths,
        mcpSocketPath: params.mcpSocketPath,
        egressSocketPath: egressSockPath,
        authProfileDir: params.authProfileDir,
        authProfileMountTarget: params.authProfileMountTarget,
        extraEnv: {
          ...params.env,
          SILAN_EGRESS_SOCK: "/run/silan/egress.sock",
          SILAN_EGRESS_PROXY_AUTH: basicAuth,
        },
      });

      return {
        command: this.bwrapBinary,
        args: spec.argv,
        cwd: params.scratchCwd,
        env: spec.env,
        isolationMode: "bwrap-minroot-unshare-all",
        bridgeRootInSandbox: SANDBOX_BRIDGE_ROOT,
        mcpSocketInSandbox: params.mcpSocketPath ? "/run/silan/mcp.sock" : undefined,
        nodePathInSandbox: spec.nodeRealPath,
        cleanup,
      };
    } catch (err) {
      await cleanupResources();
      throw err;
    }
  }
}
