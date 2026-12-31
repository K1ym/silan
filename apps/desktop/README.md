# Silan Desktop (`apps/desktop` — Tauri v2 Pure Ring-2 Thin Shell)

Silan Desktop is a pure **Ring-2** native thin shell built with **Tauri v2** (Rust). It carries zero business logic, zero raw SQL, and zero UI fork: it manages the local Silan daemon (using an embedded slim **Node 24** runtime + `silan-runtime`) and renders the exact same `@silan/web` production build served on loopback (`http://127.0.0.1:<port>`).

## Architecture Boundaries

- **Strict 4-ring layering**: `apps/desktop` never imports or modifies `packages/kernel` (Ring-0) or `packages/vm` (Ring-1). All local data, cryptography, memory, and policies remain inside the managed Silan daemon.
- **Zero UI fork**: `shell/index.html` is a minimal frameless native boot screen that redirects the main window directly to the managed local daemon URL (`http://127.0.0.1:4731/#desktopBootstrap=slnd_...` by default, with safe loopback fallback if occupied).
- **Least-privilege IPC**: `src-tauri/capabilities/default.json` grants strictly non-sensitive frameless window chrome controls (`minimize`, `maximize`, `toggle-maximize`, `close`, `start-dragging`) to `main` and `quick-summon` on `http://127.0.0.1:*` and `http://localhost:*`, with zero wildcard remote HTTPS and zero shell/filesystem plugin exposure.
- **Zero-prompt loopback bootstrap & token isolation**: `crates/silan-desktop-core` reads `<dataDir>/secrets/daemon.token` strictly inside the native Rust process, mints a 60-second single-use `slnd_<base64url>` token via `POST /api/system/desktop-bootstrap`, and drains managed daemon `stderr` into a rotating 512 KiB `<dataDir>/logs/daemon-stderr.log`. Persistent `daemon.token` never enters WebView JS memory.

## Native Capabilities

| Capability | Feature ID | Implementation |
| --- | --- | --- |
| Single-instance + managed local daemon | `F-09.01` | `tauri-plugin-single-instance`, embedded Node 24 + `silan-runtime`, port `4731` auto-attach or fallback, Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) & POSIX `SIGTERM` cleanup |
| System tray & minimize-to-tray | `F-09.01` | Native `TrayIconBuilder` polling `GET /api/system/tray-summary` every 5s (fails closed when locked/unauthenticated); closing main window hides to tray |
| Global Quick-Summon overlay | `F-03.04` | `tauri-plugin-global-shortcut` (`CmdOrCtrl+Shift+Space`, configurable via `SILAN_QUICK_SUMMON_SHORTCUT` or `<dataDir>/desktop-settings.json`) streaming `POST /api/quick-summon` (SSE) |
| OS lock / sleep security bridge | `F-09.01` | macOS (`NSDistributedNotificationCenter` + `NSWorkspace`), Windows (`WTSRegisterSessionNotification` `WM_WTSSESSION_CHANGE`/`WM_POWERBROADCAST`), Linux (`dbus-monitor` systemd-logind & ScreenSaver with graceful fallback) -> `POST /api/system/lock` |
| Pre-upgrade consistency snapshot | `F-09.03` | Detects runtime version changes via `<dataDir>/desktop-runtime-version.json` and runs `desktop-pre-upgrade-snapshot.mjs` (`packages/ports/src/backup/upgrade-snapshot.ts` WAL-safe `VACUUM INTO` + `pending-rollback.json` staging on startup failure) |

## Local Development & Runtime Assembly

### 1. Run pure-Rust core unit tests (works on headless Linux without WebKitGTK)

```bash
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml -p silan-desktop-core
```

### 2. Stage the embedded Node 24 + `silan-runtime` bundle

```bash
# Preview target layout without downloading
node scripts/build-desktop-runtime.mjs --version 2.0.0-alpha.1 --dry-run

# Stage verified Node 24 + silan-runtime into apps/desktop/src-tauri/resources/runtime/
node scripts/build-desktop-runtime.mjs --version 2.0.0-alpha.1

# Verify staged layout and SHA-256 digests
node scripts/build-desktop-runtime.mjs --verify-layout
```

Supported `--target` values: `win32-x64`, `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`.
The script downloads the official Node 24 archive and verifies it fail-closed against official `SHASUMS256.txt` (or accepts `--node-bin <path>` / `--node-cache-dir <dir>`).

### 3. Build native installers

Linux requires system Tauri v2 development headers (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libssl-dev`, `patchelf`).

```bash
cd apps/desktop
npx @tauri-apps/cli@^2 build
```

For fast local UI/daemon development without staging resources, set `SILAN_DEV_REPO_ROOT` (auto-detected from working directory) and run `npx @tauri-apps/cli@^2 dev`.

## Code Signing & Alpha vs. GA Releases

- **Alpha (`v2.0.0-alpha.*`)**: `.github/workflows/desktop-release.yml` builds **unsigned** Windows (`.exe`, `.msi`), macOS (`.dmg` for Apple Silicon + Intel), and Linux (`.AppImage`, `.deb`) installers plus `DESKTOP-SHA256SUMS.txt`.
- **GA (`v2.0.0+`) opt-in signing hooks**: Signing steps activate automatically once repository secrets are added:
  - **macOS (Apple Developer + Notarization)**: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`.
  - **Windows (Authenticode)**: `WINDOWS_CERT_PFX_BASE64`, `WINDOWS_CERT_PASSWORD`.
