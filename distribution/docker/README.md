# Silan VPS Self-Host (Docker)

Self-host the full Silan single-authoritative daemon and `@silan/web` production UI on your own Linux VPS using Node 24 slim, a non-root service account (`silan`, UID `10001`), and a persistent `/data` volume (`F-09.03`).

## Quick Start

From the repository root:

```bash
docker compose -f distribution/docker/docker-compose.yml up -d --build
```

Verify the health endpoint (unauthenticated read-only readiness check):

```bash
curl -fsS http://127.0.0.1:4731/health
```

Retrieve your auto-generated local daemon token (`0600` file inside `/data/secrets/daemon.token`) for signing into the Web UI or CLI:

```bash
docker compose -f distribution/docker/docker-compose.yml exec silan cat /data/secrets/daemon.token
```

## Reverse Proxy & HTTPS

`docker-compose.yml` publishes port `4731` strictly on `127.0.0.1:4731` by default so the daemon is never exposed over plaintext HTTP on public interfaces.

When placing Silan behind Caddy, Nginx, or a Cloudflare Tunnel:

1. Forward both HTTP and WebSocket upgrades (`Upgrade` / `Connection`) to `http://127.0.0.1:4731`.
2. Set `SILAN_PUBLIC_ORIGIN=https://your-domain.example` and pass `--trusted-proxy loopback` (or your proxy IP) in `command:` so origin and CSRF checks validate the canonical HTTPS origin cleanly.

## Sandbox Notes (`bubblewrap` & `ripgrep`)

The container image pre-installs `ripgrep` and `bubblewrap`:

- `ripgrep` works out of the box inside standard unprivileged containers.
- `bubblewrap` relies on Linux unprivileged user namespaces (`CLONE_NEWUSER`). Default Docker seccomp/AppArmor profiles may block nested user namespaces; if you enable sandboxed shell execution inside Docker, evaluate your host kernel/seccomp policy carefully rather than granting `--privileged`.

## Pre-Upgrade Consistency Snapshot & Safe Rollback (`F-09.03`)

Always capture a verified WAL-safe pre-upgrade snapshot **before** rebuilding or upgrading the container image:

```bash
TOKEN="$(docker compose -f distribution/docker/docker-compose.yml exec -T silan cat /data/secrets/daemon.token)"

# 1. Capture atomic VACUUM INTO + secrets/ pre-upgrade snapshot
curl -fsS -X POST http://127.0.0.1:4731/api/system/upgrade-snapshots \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"fromVersion":"2.0.0-alpha.1","toVersion":"2.0.0-alpha.2"}'
```

Verify the snapshot appears in the list (`GET /api/system/upgrade-snapshots`), then pull/rebuild and restart:

```bash
docker compose -f distribution/docker/docker-compose.yml up -d --build
curl -fsS http://127.0.0.1:4731/health
```

### Rolling Back After a Failed Upgrade

Snapshots are stored under `/data/.upgrade-snapshots/<snapshotId>` with `0700`/`0600` permissions and full SHA-256 + SQLite `PRAGMA integrity_check` manifests:

1. Stage an offline rollback via the API (or downgrade the image tag):
   ```bash
   curl -fsS -X POST "http://127.0.0.1:4731/api/system/upgrade-snapshots/<snapshotId>/rollback" \
     -H "Authorization: Bearer ${TOKEN}"
   ```
2. Restart the container (`docker compose -f distribution/docker/docker-compose.yml restart silan`). On startup, Silan's pre-SQLite boot hook applies `/data/.upgrade-snapshots/pending-rollback.json` offline before opening any live SQLite handles.
3. Never use `cp -al` or hard-link snapshots against `/data/secrets/*` (Silan intentionally rejects hard-linked secret files on startup).
