#!/usr/bin/env bash
set -euo pipefail

# Silan Staging Safe Deployment Script (Option B: zero cloud SSH secrets).
# Runs locally on the staging host with explicit parameters; never guesses host
# service names or probes undocumented host services.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DEFAULT_REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd -P)"

TARGET_REF="${SILAN_STAGING_TARGET_REF:-origin/main}"
REPO_DIR="${DEFAULT_REPO_DIR}"
DATA_DIR="${SILAN_DATA_DIR:-${HOME}/.silan-data}"
BACKUP_DIR="${SILAN_BACKUP_DIR:-${HOME}/.silan-backups}"
# Source-verified unauthenticated daemon liveness route (apps/daemon/src/routes/index.ts:98).
HEALTH_URL="${SILAN_STAGING_HEALTH_URL:-http://127.0.0.1:4731/health}"
HEALTH_TIMEOUT="${SILAN_STAGING_HEALTH_TIMEOUT:-30}"
RESTART_CMD="${SILAN_STAGING_RESTART_CMD:-}"
DRY_RUN=0

PREV_SHA=""
PREV_SHORT_SHA=""
PREV_BRANCH=""
PREV_LOCK_HASH="none"
NEW_LOCK_HASH="none"
TARGET_SHA=""
SNAPSHOT_DIR=""
NPM_CI_ATTEMPTED=0
WEB_DIST_BACKED_UP=0

usage() {
  cat <<'EOF'
Usage: scripts/deploy-staging.sh [options]

Zero-cloud-secret safe deployment pipeline for Silan Staging (:4731).

Options:
  --target-ref <ref>      Git ref/commit to deploy (default: origin/main or SILAN_STAGING_TARGET_REF)
  --repo-dir <dir>        Path to Silan git working tree (default: repository root)
  --data-dir <dir>        Silan data directory to snapshot (default: ${SILAN_DATA_DIR:-$HOME/.silan-data})
  --backup-dir <dir>      Backup root directory, chmod 0700 (default: ${SILAN_BACKUP_DIR:-$HOME/.silan-backups})
  --health-url <url>      Health probe URL expecting HTTP 200 (default: http://127.0.0.1:4731/health)
  --health-timeout <sec>  Max seconds to wait for health probe (default: 30)
  --restart-cmd <cmd>     Explicit shell command to restart staging service (or SILAN_STAGING_RESTART_CMD;
                          required unless --dry-run is set)
  --dry-run               Print full 6-step plan and run read-only preflight checks (zero writes,
                          zero git mutations, zero restarts)
  -h, --help              Show this help message
EOF
}

log() {
  printf '[deploy-staging] %s\n' "$*"
}

err() {
  printf '[deploy-staging] ERROR: %s\n' "$*" >&2
}

require_arg() {
  if [ "$#" -lt 2 ] || [ -z "$2" ]; then
    err "Option $1 requires a non-empty value."
    exit 2
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --target-ref)
      require_arg "$1" "${2:-}"
      TARGET_REF="$2"
      shift 2
      ;;
    --target-ref=*)
      TARGET_REF="${1#*=}"
      require_arg "--target-ref" "$TARGET_REF"
      shift
      ;;
    --repo-dir)
      require_arg "$1" "${2:-}"
      REPO_DIR="$2"
      shift 2
      ;;
    --repo-dir=*)
      REPO_DIR="${1#*=}"
      require_arg "--repo-dir" "$REPO_DIR"
      shift
      ;;
    --data-dir)
      require_arg "$1" "${2:-}"
      DATA_DIR="$2"
      shift 2
      ;;
    --data-dir=*)
      DATA_DIR="${1#*=}"
      require_arg "--data-dir" "$DATA_DIR"
      shift
      ;;
    --backup-dir)
      require_arg "$1" "${2:-}"
      BACKUP_DIR="$2"
      shift 2
      ;;
    --backup-dir=*)
      BACKUP_DIR="${1#*=}"
      require_arg "--backup-dir" "$BACKUP_DIR"
      shift
      ;;
    --health-url)
      require_arg "$1" "${2:-}"
      HEALTH_URL="$2"
      shift 2
      ;;
    --health-url=*)
      HEALTH_URL="${1#*=}"
      require_arg "--health-url" "$HEALTH_URL"
      shift
      ;;
    --health-timeout)
      require_arg "$1" "${2:-}"
      HEALTH_TIMEOUT="$2"
      shift 2
      ;;
    --health-timeout=*)
      HEALTH_TIMEOUT="${1#*=}"
      require_arg "--health-timeout" "$HEALTH_TIMEOUT"
      shift
      ;;
    --restart-cmd)
      require_arg "$1" "${2:-}"
      RESTART_CMD="$2"
      shift 2
      ;;
    --restart-cmd=*)
      RESTART_CMD="${1#*=}"
      require_arg "--restart-cmd" "$RESTART_CMD"
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "Unknown option: $1"
      usage >&2
      exit 2
      ;;
  esac
done

hash_file_or_none() {
  local target_file="$1"
  if [ ! -f "$target_file" ]; then
    printf 'none'
    return 0
  fi
  SILAN_HASH_FILE="$target_file" node --input-type=module -e '
    import crypto from "node:crypto";
    import fs from "node:fs";
    const data = fs.readFileSync(process.env.SILAN_HASH_FILE);
    process.stdout.write(crypto.createHash("sha256").update(data).digest("hex"));
  '
}

probe_health() {
  local url="$1"
  local timeout_sec="$2"
  SILAN_PROBE_URL="$url" SILAN_PROBE_TIMEOUT_SEC="$timeout_sec" node --input-type=module -e '
    const url = process.env.SILAN_PROBE_URL;
    const timeoutMs = Number(process.env.SILAN_PROBE_TIMEOUT_SEC) * 1000;
    const deadline = Date.now() + timeoutMs;
    let lastDetail = "no response received";

    while (Date.now() <= deadline) {
      const remaining = Math.max(250, deadline - Date.now());
      try {
        const res = await fetch(url, {
          method: "GET",
          signal: AbortSignal.timeout(Math.min(3000, remaining)),
          headers: { accept: "application/json, text/plain, */*" },
        });
        const contentType = res.headers.get("content-type") ?? "";
        const text = await res.text();
        if (res.status === 200) {
          let jsonOk = true;
          if (contentType.includes("json")) {
            try {
              const parsed = JSON.parse(text);
              if (parsed && typeof parsed === "object" && parsed.ok === false) {
                jsonOk = false;
                lastDetail = `HTTP 200 but JSON ok=false (${text.slice(0, 160)})`;
              }
            } catch (parseErr) {
              jsonOk = false;
              lastDetail = `HTTP 200 but invalid JSON body: ${parseErr.message}`;
            }
          }
          if (jsonOk) {
            console.log(`[deploy-staging] Health check passed: HTTP 200 from ${url}`);
            process.exit(0);
          }
        } else {
          lastDetail = `HTTP ${res.status} (${text.slice(0, 160).replace(/\s+/g, " ")})`;
        }
      } catch (e) {
        lastDetail = e instanceof Error ? e.message : String(e);
      }
      if (Date.now() + 500 > deadline) break;
      await new Promise((r) => setTimeout(r, 1000));
    }

    console.error(`[deploy-staging] ERROR: Health check timed out after ${timeoutMs / 1000}s for ${url}; last result: ${lastDetail}`);
    process.exit(1);
  '
}

create_data_snapshot() {
  local src_dir="$1"
  local dst_dir="$2"
  SILAN_SRC_DIR="$src_dir" \
  SILAN_DST_DIR="$dst_dir" \
  SILAN_PREV_SHA="$PREV_SHA" \
  SILAN_TARGET_REF="$TARGET_REF" \
  SILAN_TARGET_SHA="$TARGET_SHA" \
  node --input-type=module -e '
    import fs from "node:fs";
    import path from "node:path";
    import { DatabaseSync } from "node:sqlite";

    const srcRoot = process.env.SILAN_SRC_DIR;
    const dstRoot = process.env.SILAN_DST_DIR;
    const SQLITE_MAGIC = Buffer.from("SQLite format 3\0", "utf8");
    const SQLITE_EXT_RX = /\.(?:sqlite|db)$/i;
    const SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"];
    const EPHEMERAL_LOCK_BASES = new Set(["daemon.lock.sqlite"]);

    const sqliteSnapshots = [];
    const copiedFiles = [];
    const skippedSidecars = [];
    const skippedEphemeralLocks = [];

    function isSqliteFile(filePath, size) {
      if (size < SQLITE_MAGIC.length || !SQLITE_EXT_RX.test(filePath)) return false;
      const fd = fs.openSync(filePath, "r");
      try {
        const buf = Buffer.alloc(SQLITE_MAGIC.length);
        const bytesRead = fs.readSync(fd, buf, 0, SQLITE_MAGIC.length, 0);
        return bytesRead === SQLITE_MAGIC.length && buf.equals(SQLITE_MAGIC);
      } finally {
        fs.closeSync(fd);
      }
    }

    function snapshotSqlite(srcFile, dstFile) {
      if (dstFile.includes("\0")) {
        throw new Error(`Invalid NUL byte in snapshot destination path: ${dstFile}`);
      }
      const sqlDst = "\x27" + dstFile.replaceAll("\x27", "\x27\x27") + "\x27";
      let db = null;
      let openMode = "readOnly";
      try {
        try {
          db = new DatabaseSync(srcFile, { readOnly: true });
          db.exec("PRAGMA busy_timeout = 5000;");
          db.exec(`VACUUM INTO ${sqlDst};`);
        } catch (roErr) {
          if (db) {
            try { db.close(); } catch {}
            db = null;
          }
          // Fallback for WAL databases without an active -shm index file:
          // query_only prevents writes to the source DB while allowing SQLite to read WAL safely.
          openMode = "query_only";
          db = new DatabaseSync(srcFile);
          db.exec("PRAGMA busy_timeout = 5000;");
          db.exec("PRAGMA query_only = ON;");
          db.exec(`VACUUM INTO ${sqlDst};`);
        }
      } finally {
        if (db) db.close();
      }
      fs.chmodSync(dstFile, 0o600);

      const verifyDb = new DatabaseSync(dstFile, { readOnly: true });
      try {
        const row = verifyDb.prepare("PRAGMA integrity_check;").get();
        const verdict = row?.integrity_check;
        if (verdict !== "ok") {
          throw new Error(`SQLite snapshot integrity_check failed for ${srcFile}: ${String(verdict)}`);
        }
      } finally {
        verifyDb.close();
      }
      return openMode;
    }

    function walkAndCopy(curSrc, curDst) {
      fs.mkdirSync(curDst, { recursive: true, mode: 0o700 });
      fs.chmodSync(curDst, 0o700);
      const entries = fs.readdirSync(curSrc).sort();
      const sqliteBases = new Set();

      // Pre-identify real SQLite files in this directory so we skip their live WAL/SHM/journal sidecars,
      // while excluding ephemeral exclusive process-lock DBs (e.g. daemon.lock.sqlite) held by a live daemon.
      for (const name of entries) {
        if (EPHEMERAL_LOCK_BASES.has(name)) continue;
        const srcPath = path.join(curSrc, name);
        const st = fs.lstatSync(srcPath);
        if (st.isFile() && isSqliteFile(srcPath, st.size)) {
          sqliteBases.add(name);
        }
      }

      for (const name of entries) {
        const srcPath = path.join(curSrc, name);
        const dstPath = path.join(curDst, name);
        const rel = path.relative(srcRoot, srcPath).split(path.sep).join("/");
        const st = fs.lstatSync(srcPath);

        if (st.isFile()) {
          const isEphemeralLock =
            EPHEMERAL_LOCK_BASES.has(name) ||
            SIDECAR_SUFFIXES.some(
              (sfx) => name.endsWith(sfx) && EPHEMERAL_LOCK_BASES.has(name.slice(0, -sfx.length)),
            );
          if (isEphemeralLock) {
            skippedEphemeralLocks.push(rel);
            continue;
          }
          const isSidecarOfSnapshotted = SIDECAR_SUFFIXES.some(
            (sfx) => name.endsWith(sfx) && sqliteBases.has(name.slice(0, -sfx.length)),
          );
          if (isSidecarOfSnapshotted) {
            skippedSidecars.push(rel);
            continue;
          }
          if (sqliteBases.has(name)) {
            const openMode = snapshotSqlite(srcPath, dstPath);
            sqliteSnapshots.push({
              path: rel,
              method: "node:sqlite VACUUM INTO",
              openMode,
              integrityCheck: "ok",
            });
            continue;
          }
          fs.copyFileSync(srcPath, dstPath);
          fs.chmodSync(dstPath, 0o600);
          copiedFiles.push(rel);
        } else if (st.isDirectory()) {
          walkAndCopy(srcPath, dstPath);
        } else if (st.isSymbolicLink()) {
          fs.symlinkSync(fs.readlinkSync(srcPath), dstPath);
          copiedFiles.push(`${rel} (symlink)`);
        }
      }
    }

    const dataDst = path.join(dstRoot, "data");
    walkAndCopy(srcRoot, dataDst);

    const manifest = {
      createdAt: new Date().toISOString(),
      prevSha: process.env.SILAN_PREV_SHA,
      targetRef: process.env.SILAN_TARGET_REF,
      targetSha: process.env.SILAN_TARGET_SHA,
      sourceDataDir: srcRoot,
      snapshotDataDir: dataDst,
      sqliteSnapshots,
      copiedFileCount: copiedFiles.length,
      skippedSidecars,
      skippedEphemeralLocks,
    };
    const manifestPath = path.join(dstRoot, "backup-manifest.json");
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(manifestPath, 0o600);
    console.log(
      `[deploy-staging] Backup complete: ${sqliteSnapshots.length} SQLite DB(s) via VACUUM INTO + ${copiedFiles.length} other file(s) -> ${dstRoot}`,
    );
  '
}

# ==============================================================================
# Step 1: Preflight Checks (strictly read-only when --dry-run is set)
# ==============================================================================
log "[Step 1/6] Running preflight checks..."

for cmd in git node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    err "Required command not found in PATH: $cmd"
    exit 1
  fi
done

if ! [[ "$HEALTH_TIMEOUT" =~ ^[1-9][0-9]*$ ]]; then
  err "--health-timeout must be a positive integer (got: $HEALTH_TIMEOUT)"
  exit 2
fi

if ! [[ "$HEALTH_URL" =~ ^https?:// ]]; then
  err "--health-url must start with http:// or https:// (got: $HEALTH_URL)"
  exit 2
fi

if [[ "$TARGET_REF" == -* ]]; then
  err "--target-ref must not start with '-' (got: $TARGET_REF)"
  exit 2
fi

if [ ! -d "$REPO_DIR" ]; then
  err "Repository directory does not exist: $REPO_DIR"
  exit 1
fi
REPO_DIR="$(cd "$REPO_DIR" && pwd -P)"

if ! git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  err "Not a git working tree: $REPO_DIR"
  exit 1
fi

DIRTY_TRACKED="$(git -C "$REPO_DIR" status --porcelain --untracked-files=no)"
if [ -n "$DIRTY_TRACKED" ]; then
  err "Repository has uncommitted tracked changes (refusing to overwrite local work):"
  printf '%s\n' "$DIRTY_TRACKED" >&2
  exit 1
fi

if [ ! -d "$DATA_DIR" ]; then
  err "Data directory does not exist: $DATA_DIR"
  exit 1
fi
DATA_DIR="$(cd "$DATA_DIR" && pwd -P)"

BACKUP_DIR_ABS="$(SILAN_PATH_CHECK="$BACKUP_DIR" node --input-type=module -e 'import path from "node:path"; process.stdout.write(path.resolve(process.env.SILAN_PATH_CHECK));')"
if [ "$BACKUP_DIR_ABS" = "$DATA_DIR" ] || [[ "$BACKUP_DIR_ABS" == "${DATA_DIR}/"* ]]; then
  err "--backup-dir ($BACKUP_DIR_ABS) must not be inside --data-dir ($DATA_DIR)"
  exit 1
fi

if [ "$DRY_RUN" -eq 0 ] && [ -z "$RESTART_CMD" ]; then
  err "--restart-cmd (or SILAN_STAGING_RESTART_CMD) is required unless --dry-run is set."
  err "This script intentionally never guesses host systemd unit names or probes host services."
  exit 2
fi

PREV_SHA="$(git -C "$REPO_DIR" rev-parse HEAD)"
PREV_SHORT_SHA="${PREV_SHA:0:12}"
PREV_BRANCH="$(git -C "$REPO_DIR" symbolic-ref --quiet --short HEAD || true)"
PREV_LOCK_HASH="$(hash_file_or_none "${REPO_DIR}/package-lock.json")"

REMOTE_CANDIDATE=""
HAS_MATCHING_REMOTE=0
if [[ "$TARGET_REF" == */* ]]; then
  REMOTE_CANDIDATE="${TARGET_REF%%/*}"
  if git -C "$REPO_DIR" remote | grep -Fxq "$REMOTE_CANDIDATE"; then
    HAS_MATCHING_REMOTE=1
  fi
fi

if [ "$DRY_RUN" -eq 1 ]; then
  TARGET_SHA="$(git -C "$REPO_DIR" rev-parse --verify --quiet "${TARGET_REF}^{commit}" || true)"
  if [ -z "$TARGET_SHA" ] && [ "$HAS_MATCHING_REMOTE" -eq 1 ]; then
    REMOTE_BRANCH="${TARGET_REF#*/}"
    REMOTE_LS="$(git -C "$REPO_DIR" ls-remote --heads --tags "$REMOTE_CANDIDATE" "$REMOTE_BRANCH" 2>/dev/null | head -n 1 || true)"
    if [ -n "$REMOTE_LS" ]; then
      TARGET_SHA="${REMOTE_LS%%$'\t'*} (via read-only ls-remote; real run will git fetch)"
    else
      err "Target ref '$TARGET_REF' is neither locally resolvable nor found on remote '$REMOTE_CANDIDATE'."
      exit 1
    fi
  elif [ -z "$TARGET_SHA" ]; then
    err "Target ref '$TARGET_REF' cannot be resolved locally and has no matching configured remote."
    exit 1
  fi

  WEB_PKG_NOW="absent (apps/web/dist will be preserved untouched)"
  if [ -f "${REPO_DIR}/apps/web/package.json" ]; then
    WEB_PKG_NOW="present (apps/web will be built to apps/web/dist)"
  fi
  WEB_DIST_STATE="absent"
  if [ -d "${REPO_DIR}/apps/web/dist" ]; then
    WEB_DIST_STATE="present (${REPO_DIR}/apps/web/dist)"
  fi

  log "=== DRY-RUN EXECUTION PLAN (read-only; zero files written, zero git changes, zero restarts) ==="
  log "  Repo directory   : ${REPO_DIR}"
  log "  Current HEAD     : ${PREV_SHA} (branch: ${PREV_BRANCH:-<detached>})"
  log "  Target ref       : ${TARGET_REF} -> ${TARGET_SHA}"
  log "  Data directory   : ${DATA_DIR}"
  log "  Backup directory : ${BACKUP_DIR_ABS} (mode 0700; snapshot pattern: staging-<UTC>-${PREV_SHORT_SHA})"
  log "  Health probe     : ${HEALTH_URL} (timeout: ${HEALTH_TIMEOUT}s, expects HTTP 200)"
  if [ -n "$RESTART_CMD" ]; then
    log "  Restart command  : ${RESTART_CMD}"
  else
    log "  Restart command  : <UNSET> (WARN: --restart-cmd or SILAN_STAGING_RESTART_CMD is required for real runs)"
  fi
  log "  Frontend build   : apps/web/package.json is ${WEB_PKG_NOW}; existing apps/web/dist is ${WEB_DIST_STATE}"
  log "  Planned steps:"
  log "    1. Preflight checks (tracked git cleanliness, remote fetch if configured, target ref resolution)"
  log "    2. Backup ${DATA_DIR} into chmod 0700 snapshot (node:sqlite VACUUM INTO + integrity_check + files)"
  log "    3. Update repo to ${TARGET_REF}; run 'npm ci' only if package-lock.json changes or node_modules is missing"
  log "    4. Conditional frontend build (only if apps/web/package.json exists; otherwise preserve apps/web/dist)"
  log "    5. Run restart command and poll ${HEALTH_URL} for HTTP 200 (timeout ${HEALTH_TIMEOUT}s)"
  log "    6. On any failure in steps 3-5: auto-rollback to ${PREV_SHA}, restore deps if needed, restart, re-probe health, preserve backup snapshot"
  log "Dry-run preflight checks passed."
  exit 0
fi

if [ "$HAS_MATCHING_REMOTE" -eq 1 ]; then
  log "Fetching remote '${REMOTE_CANDIDATE}'..."
  git -C "$REPO_DIR" fetch --prune "$REMOTE_CANDIDATE"
fi

if ! TARGET_SHA="$(git -C "$REPO_DIR" rev-parse --verify "${TARGET_REF}^{commit}" 2>/dev/null)"; then
  err "Unable to resolve target ref '${TARGET_REF}' to a commit."
  exit 1
fi

log "Preflight OK: ${PREV_SHA} (${PREV_BRANCH:-detached}) -> ${TARGET_SHA} (${TARGET_REF})"

# ==============================================================================
# Step 2: Pre-Upgrade Data-Safe Backup
# ==============================================================================
log "[Step 2/6] Creating pre-upgrade data snapshot..."
umask 077
mkdir -m 0700 -p "$BACKUP_DIR_ABS"
chmod 0700 "$BACKUP_DIR_ABS"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SNAPSHOT_DIR="${BACKUP_DIR_ABS}/staging-${TIMESTAMP}-${PREV_SHORT_SHA}"
if [ -e "$SNAPSHOT_DIR" ]; then
  SNAPSHOT_DIR="${SNAPSHOT_DIR}-$$"
fi
mkdir -m 0700 "$SNAPSHOT_DIR"
chmod 0700 "$SNAPSHOT_DIR"

create_data_snapshot "$DATA_DIR" "$SNAPSHOT_DIR"
log "Snapshot preserved at: ${SNAPSHOT_DIR}"

# ==============================================================================
# Steps 3-5 Helpers (explicit return codes for reliable rollback under set -e)
# ==============================================================================
step_update_code_and_deps() {
  log "[Step 3/6] Updating repository to ${TARGET_REF} (${TARGET_SHA})..."
  if [ -n "$PREV_BRANCH" ] && git -C "$REPO_DIR" merge-base --is-ancestor "$PREV_SHA" "$TARGET_SHA" >/dev/null 2>&1; then
    git -C "$REPO_DIR" merge --ff-only "$TARGET_SHA" || return 1
  else
    git -C "$REPO_DIR" checkout --detach "$TARGET_SHA" || return 1
  fi

  NEW_LOCK_HASH="$(hash_file_or_none "${REPO_DIR}/package-lock.json")" || return 1
  if [ -f "${REPO_DIR}/package-lock.json" ]; then
    if [ "$NEW_LOCK_HASH" != "$PREV_LOCK_HASH" ] || [ ! -d "${REPO_DIR}/node_modules" ]; then
      log "Running npm ci (lockfile changed or node_modules missing)..."
      NPM_CI_ATTEMPTED=1
      (cd "$REPO_DIR" && npm ci) || return 1
    else
      log "package-lock.json unchanged and node_modules present; skipping npm ci."
    fi
  else
    log "No root package-lock.json present; skipping npm ci."
  fi
  return 0
}

step_conditional_frontend_build() {
  log "[Step 4/6] Evaluating conditional frontend build..."
  if [ ! -f "${REPO_DIR}/apps/web/package.json" ]; then
    if [ -d "${REPO_DIR}/apps/web/dist" ]; then
      log "apps/web/package.json not present (legacy frontend retired); preserving existing ${REPO_DIR}/apps/web/dist untouched."
    else
      log "apps/web/package.json not present (legacy frontend retired); skipping frontend build."
    fi
    return 0
  fi

  if [ -d "${REPO_DIR}/apps/web/dist" ]; then
    log "Backing up existing apps/web/dist before rebuilding..."
    cp -a "${REPO_DIR}/apps/web/dist" "${SNAPSHOT_DIR}/pre-deploy-web-dist" || return 1
    WEB_DIST_BACKED_UP=1
  fi

  if [ -f "${REPO_DIR}/packages/ui/package.json" ] && [ -f "${REPO_DIR}/packages/ui/package-lock.json" ]; then
    log "Installing packages/ui dependencies..."
    (cd "${REPO_DIR}/packages/ui" && npm ci) || return 1
  fi

  if [ -f "${REPO_DIR}/apps/web/package-lock.json" ]; then
    log "Installing apps/web dependencies..."
    (cd "${REPO_DIR}/apps/web" && npm ci) || return 1
  fi

  log "Building apps/web -> apps/web/dist..."
  (cd "${REPO_DIR}/apps/web" && npm run build) || return 1

  if [ ! -f "${REPO_DIR}/apps/web/dist/index.html" ]; then
    err "apps/web build finished without producing ${REPO_DIR}/apps/web/dist/index.html"
    return 1
  fi
  return 0
}

step_restart_and_probe() {
  log "[Step 5/6] Executing restart command and probing ${HEALTH_URL}..."
  (cd "$REPO_DIR" && bash -c "$RESTART_CMD") || return 1
  probe_health "$HEALTH_URL" "$HEALTH_TIMEOUT" || return 1
  return 0
}

perform_rollback() {
  local failure_stage="$1"
  local rollback_errors=0
  err "================================================================"
  err "[Step 6/6] Deployment failed during: ${failure_stage}"
  err "Starting automatic rollback to PREV_SHA=${PREV_SHA}..."
  err "================================================================"

  set +e
  if [ -n "$PREV_BRANCH" ]; then
    git -C "$REPO_DIR" checkout -f "$PREV_BRANCH"
    if [ $? -ne 0 ]; then rollback_errors=$((rollback_errors + 1)); fi
    git -C "$REPO_DIR" reset --hard "$PREV_SHA"
    if [ $? -ne 0 ]; then rollback_errors=$((rollback_errors + 1)); fi
  else
    git -C "$REPO_DIR" checkout --detach -f "$PREV_SHA"
    if [ $? -ne 0 ]; then rollback_errors=$((rollback_errors + 1)); fi
  fi

  local restored_lock_hash
  restored_lock_hash="$(hash_file_or_none "${REPO_DIR}/package-lock.json")"
  if [ -f "${REPO_DIR}/package-lock.json" ]; then
    if [ "$NPM_CI_ATTEMPTED" -eq 1 ] || [ "$restored_lock_hash" != "$NEW_LOCK_HASH" ] || [ ! -d "${REPO_DIR}/node_modules" ]; then
      log "[Rollback] Restoring dependencies via npm ci..."
      (cd "$REPO_DIR" && npm ci)
      if [ $? -ne 0 ]; then rollback_errors=$((rollback_errors + 1)); fi
    fi
  fi

  if [ "$WEB_DIST_BACKED_UP" -eq 1 ] && [ -d "${SNAPSHOT_DIR}/pre-deploy-web-dist" ]; then
    log "[Rollback] Restoring previous apps/web/dist..."
    rm -rf "${REPO_DIR}/apps/web/dist" && cp -a "${SNAPSHOT_DIR}/pre-deploy-web-dist" "${REPO_DIR}/apps/web/dist"
    if [ $? -ne 0 ]; then rollback_errors=$((rollback_errors + 1)); fi
  fi

  log "[Rollback] Re-running restart command..."
  (cd "$REPO_DIR" && bash -c "$RESTART_CMD")
  if [ $? -ne 0 ]; then rollback_errors=$((rollback_errors + 1)); fi

  log "[Rollback] Verifying rolled-back service health at ${HEALTH_URL}..."
  probe_health "$HEALTH_URL" "$HEALTH_TIMEOUT"
  local health_rc=$?
  set -e

  if [ "$rollback_errors" -eq 0 ] && [ "$health_rc" -eq 0 ]; then
    err "Rollback to ${PREV_SHA} succeeded and health check passed."
  else
    err "CRITICAL: Rollback encountered errors (rollback_errors=${rollback_errors}, health_rc=${health_rc}). Immediate manual intervention required!"
  fi
  err "Pre-upgrade backup snapshot preserved intact at: ${SNAPSHOT_DIR}"
}

# ==============================================================================
# Execute Rollback-Protected Pipeline (Steps 3-5)
# ==============================================================================
if ! step_update_code_and_deps; then
  perform_rollback "Step 3 (code update / npm ci)"
  exit 1
fi

if ! step_conditional_frontend_build; then
  perform_rollback "Step 4 (conditional frontend build)"
  exit 1
fi

if ! step_restart_and_probe; then
  perform_rollback "Step 5 (restart / health probe)"
  exit 1
fi

log "Deployment succeeded: ${PREV_SHA} -> ${TARGET_SHA} (${TARGET_REF})"
log "Pre-upgrade backup snapshot retained at: ${SNAPSHOT_DIR}"
