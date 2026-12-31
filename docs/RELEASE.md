# Silan CI 门禁与发布手册（RELEASE）

[研发与验收](DEV_WORKFLOW.md) · [路线图](architecture/ROADMAP.md#direction-review) · [当前可用](product/NOW.md) · [CI 工作流](../.github/workflows/ci.yml) · [测试环境发布脚本](../scripts/deploy-staging.sh)

本文记录 Silan 的自动化 CI 门禁、测试环境（`:4731` Staging）零云端密钥安全发布与回滚流程，以及 `v0.6` 桌面打包与跨平台发布的预留记录位。治理与审批权限仍以 [DEV_WORKFLOW.md §3](DEV_WORKFLOW.md#3-merge--release-authority-approved-by-lev-2026-12-17) 为准。

---

## 1. CI 门禁（`.github/workflows/ci.yml`）

工作流在推送 `main` 与所有 Pull Request 上触发，统一实施最小权限与资源护栏：

- **最小权限**：顶层 `permissions: { contents: read }`。
- **并发取消**：`group: ci-${{ github.workflow }}-${{ github.ref }}`，`cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}`（PR 自动取消过时运行，`main` 主线运行不取消）。
- **显式超时**：`verify` 限制 `20` 分钟，`verify-frontend` 限制 `15` 分钟。

### 1.1 `verify` 作业

1. **依赖与系统环境**：Node `24`、`npm ci`、`bubblewrap` 与 `ripgrep`。
2. **Playwright Chromium 缓存**：提取 `package-lock.json` 中 `node_modules/playwright-core` 条目的版本与完整性哈希，通过 `actions/cache@v4` 缓存 `~/.cache/ms-playwright`（key 绑定 `runner.os`、`runner.arch` 与该哈希）；命中缓存直接跳过下载，未命中才执行 `npx playwright-core install chromium`（供托管浏览器测试套件使用）。
3. **生产依赖安全审计**：运行 `npm audit --omit=dev --audit-level=high` 并将完整报告输出至日志与 GitHub Actions Step Summary。
   - **截至 2026-12-25 实测现状**：存在 `4 high / 0 critical`（另含 `2 moderate / 1 low`），4 项 high 均来自单一上游传递依赖链 `mailparser@3.15.6 -> html-to-text -> htmlparser2 -> domutils <=4.0.2`（`GHSA-42h4-gpjh-8xhf`、`GHSA-67qx-9g9r-35qr`），上游暂未提供无破坏升级修复（`npm audit fix --force` 仅建议降级至 `mailparser@3.15.0`）。
   - **CI 策略**：该步骤当前保持 `continue-on-error: true` 并附 `::warning::` 告警与 Step Summary 完整报告——既不引入破坏锁文件的强制降级、不制造必红假门禁，也不静默漏报新增漏洞；上游修复后移除 `continue-on-error: true` 即可切换为硬阻断门禁。
4. **类型、边界与测试门禁**：`npx tsc --noEmit`、`npm run typecheck:contracts-browser`、`npm test`（覆盖四环边界、品牌规范、设计系统 Gate v2 `schemaVersion: 2`、文档入链与内核/后端全量测试套件）、`npm run eval:v02`。

### 1.2 `verify-frontend` 作业

- 始终执行 `node --test tests/brand-boundary.test.ts`，守卫 6 个保留独立 Logo 与品牌边界。
- 对 `packages/ui`（`npm ci` + `typecheck` + `Vitest`）、`apps/web`（`npm ci` + `typecheck` + `Vitest` + `vite build -> apps/web/dist/`）与独立双语官网 `apps/website`（`npm ci` + `tsc --noEmit && vite build`）三端执行自动验收（已清理退役的 `apps/ui-docs` 与离线原型条件步骤）。

---

## 2. 测试环境（`:4731` Staging）零云端密钥安全发布（方案 B）

### 2.1 安全原则与前置约束

- **零云端密钥**：严禁在 GitHub Actions 或 GitHub Secrets 中存放任何 VPS SSH 密钥；Staging 更新仅由运维者在目标宿主机本地会话中显式执行 [scripts/deploy-staging.sh](../scripts/deploy-staging.sh)。
- **零猜测宿主机服务**：脚本严禁硬编码或探测宿主机 systemd/supervisor 单元名；非 `--dry-run` 模式必须显式通过 `--restart-cmd` 或环境变量 `SILAN_STAGING_RESTART_CMD` 提供重启命令，缺失时直接报错退出。
- **源码核实的探活端点**：按 [apps/daemon/src/routes/index.ts#L98](../apps/daemon/src/routes/index.ts#L98) 与 [apps/cli/src/client.ts#L378](../apps/cli/src/client.ts#L378)，Silan Daemon 未鉴权健康检查端点为 `GET /health`（默认 `http://127.0.0.1:4731/health`；受管理鉴权保护的纯内存 O(1) 能力探针 `GET /api/health` 位于 [apps/daemon/src/routes/core.ts#L163](../apps/daemon/src/routes/core.ts#L163)），必要时可用 `--health-url` 覆盖。
- **生产策略不变**：Staging 发布保持安全冷启动默认策略（`authorizationMode="legacy_trust_cell"`、`enableDetachedRuns=false`、零存量库自动迁移）；`v0.5.9` 已提供受主权人类鉴权保护的持久化热切接口 `GET/PUT /api/settings/execution-policy`（优先级 `CLI/env > persisted > default`），内核修改与正式打标仍须按 [DEV_WORKFLOW.md §3](DEV_WORKFLOW.md#3-merge--release-authority-approved-by-lev-2026-12-17) 经 Lev 批准。

### 2.2 6 步安全流水线

1. **前置检查**：验证 `git`/`node`/`npm` 可用、仓库工作树有效且无未提交的已跟踪改动（允许未跟踪的保留构建物如 `apps/web/dist`）、数据目录存在且备份目录未嵌套于数据目录内、目标 ref 可解析（`--dry-run` 下仅只读校验，不执行 `git fetch`）。
2. **升级前数据安全备份**：以 `0700` 权限创建备份目录及 `staging-<UTC>-<PREV_SHA>` 快照目录；对 `.sqlite`/`.db` 使用 Node 内置 `node:sqlite` 执行 `VACUUM INTO`（热写安全，并逐库校验 `PRAGMA integrity_check = ok`，跳过已并入快照的 `-wal`/`-shm`/`-journal` 旁路文件），同步拷贝非 SQLite 产物并写入 `backup-manifest.json`。
3. **更新代码与依赖**：记录 `PREV_SHA` 与 `package-lock.json` SHA-256；可快进时 `git merge --ff-only`，否则分离检出目标提交；仅在 `package-lock.json` 发生变化或缺少 `node_modules` 时执行 `npm ci`。
4. **前端构建与旧产物备份**：`apps/web/vite.config.ts` 已对齐输出至 `apps/web/dist/`；脚本在构建前自动备份既有 `apps/web/dist` 至快照目录 `pre-deploy-web-dist`，随后安装 `packages/ui` 与 `apps/web` 依赖并执行构建、校验 `apps/web/dist/index.html` 存在。
5. **重启与健康探活**：执行 `--restart-cmd`，在 `--health-timeout` 秒内轮询 `--health-url`，要求返回 HTTP `200`（若为 JSON 且含 `ok: false` 视为失败）。
6. **失败自动回滚**：步骤 3–5 任一步失败时，自动将仓库还原至 `PREV_SHA`（必要时重新 `npm ci` 及恢复旧 `apps/web/dist`）、再次执行 `--restart-cmd` 并复核健康状态；**步骤 2 的数据快照始终完整保留**供人工排查或数据恢复。

### 2.3 参数与用法示例

| 参数 | 环境变量默认值 | 缺省值 | 说明 |
| --- | --- | --- | --- |
| `--target-ref <ref>` | `SILAN_STAGING_TARGET_REF` | `origin/main` | 目标发布提交、标签或远程分支 |
| `--repo-dir <dir>` | — | 脚本上级仓库根 | Silan Git 工作树路径 |
| `--data-dir <dir>` | `SILAN_DATA_DIR` | `$HOME/.silan-data` | 需备份的本地数据目录 |
| `--backup-dir <dir>` | `SILAN_BACKUP_DIR` | `$HOME/.silan-backups` | `0700` 快照根目录 |
| `--health-url <url>` | `SILAN_STAGING_HEALTH_URL` | `http://127.0.0.1:4731/health` | 健康检查地址（HTTP 200） |
| `--health-timeout <sec>` | `SILAN_STAGING_HEALTH_TIMEOUT` | `30` | 健康探活超时秒数 |
| `--restart-cmd <cmd>` | `SILAN_STAGING_RESTART_CMD` | 无（非 dry-run 必填） | 显式重启测试环境服务的命令 |
| `--dry-run` | — | 关闭 | 仅打印 6 步计划并做只读前置校验 |

**只读预检（先执行）**：

```bash
./scripts/deploy-staging.sh \
  --target-ref origin/main \
  --data-dir "$HOME/.silan-data" \
  --backup-dir "$HOME/.silan-backups" \
  --health-url "http://127.0.0.1:4731/health" \
  --restart-cmd "<your-explicit-staging-restart-command>" \
  --dry-run
```

**正式更新**：

```bash
SILAN_STAGING_RESTART_CMD="<your-explicit-staging-restart-command>" \
  ./scripts/deploy-staging.sh --target-ref origin/main
```

### 2.4 回滚与数据恢复说明

- **代码自动回滚**：若步骤 3–5 失败，脚本自动切回 `PREV_SHA`、恢复依赖与服务并重新探活，退出码为 `1`（提示本次升级未生效），同时打印完整保留的快照目录路径。
- **手动回退到指定历史提交**：再次执行 `./scripts/deploy-staging.sh --target-ref <prev-sha> --restart-cmd "<cmd>"`（同样会先生成当前数据快照再切换）。
- **从备份快照恢复数据**：脚本不会自动覆盖实时数据目录。如需回退数据库内容，先停止测试环境服务，核对 `<backup-dir>/staging-<UTC>-<PREV_SHA>/backup-manifest.json`，确认快照完整性后将 `<snapshot>/data/` 拷回 `--data-dir`（清理残留旧 `-wal`/`-shm` 文件），再重启并验证 `/health`。

---

<a id="3-eremionsilan-npm-接管分发与-v06-跨平台发布"></a>
## 3. 统一 `2.0.0-alpha.x` → `2.0.0` 版本线、`@eremion/silan` 分发与跨平台交付

> 内外统一采用单一 SemVer **`≥ 2.0.0`** 版本线（全仓 `package.json`、npm 包 **`@eremion/silan`**、GitHub Release 与桌面安装包一致对齐 **`2.0.0-alpha.1`** → `beta/rc` → `2.0.0` 正式版，避免与旧仓 `1.3.1` 产生双版本号心智负担或 SemVer 降级）。预发布走 `--tag next`，不覆盖旧 `1.3.1` `latest` 直至正式版 `2.0.0`。配套脚本见 [scripts/build-npm-release.mjs](../scripts/build-npm-release.mjs)、[scripts/build-desktop-runtime.mjs](../scripts/build-desktop-runtime.mjs)、[distribution/npm/package.json](../distribution/npm/package.json)、[release.yml](../.github/workflows/release.yml) 与 [desktop-release.yml](../.github/workflows/desktop-release.yml)。

| 项目 | 状态 | 发布口径 |
| --- | --- | --- |
| npm CLI 启动器（`@eremion/silan`） | 已落地（`2.0.0-alpha.1` + CI 自动化流 + 回归单测） | 零外部依赖，从 GitHub Release 下载 `silan-runtime-v<ver>.tar.gz` 并在解压前强制校验 `SHA256SUMS.txt` 与 tar 防穿越 |
| 预发布与正式渠道（`next` / `latest`） | 已落地门禁 | `2.0.0-alpha/beta/rc` 强制走 `--tag next --provenance`（CI 硬阻断预发布覆盖 `latest`）；`< 2.0.0` 版本号硬拒阻 |
| 托管前端（`infra/web/` → `app.silan.io`） | 已落地（预览/生产隔离 + `release.yml` 门禁） | Cloudflare Workers Static Assets + Clerk/Relay 设备选择，由 `deploy_web=true` 与 `CLOUDFLARE_API_TOKEN` 显式放行 |
| 桌面薄壳与跨平台安装包（macOS / Win / Linux）+ Docker | 已落地（`apps/desktop` Tauri v2 + `desktop-release.yml` + `Dockerfile`） | 零捆绑 `@openai/codex`（自动扫描用户本机 CLI），预发布期未签名 + `DESKTOP-SHA256SUMS.txt`（Windows 预发布出 NSIS `.exe`，GA 同出 `.exe`/`.msi`），GA 接入签名证书 |
