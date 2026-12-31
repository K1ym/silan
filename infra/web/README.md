# Silan Hosted Web (`app.silan.io`)

Cloudflare Workers Static Assets deployment package for the hosted Silan web portal (`https://app.silan.io`).

- Serves the standard built `apps/web/dist/` bundle without mutating local-first daemon assumptions (`127.0.0.1:4731` stays 100% independent).
- Provides `/healthz` readiness checks and `/runtime-config.json` (allowlisted public runtime configuration only; zero secret keys).
- Enforces `Cache-Control: no-cache` + security headers on SPA routes and `Cache-Control: public, max-age=31536000, immutable` on `/assets/*`.
- Supports isolated preview deployments (`silan-app-preview` on `*.workers.dev`) before production cutover on `app.silan.io`.

## Files

- [`wrangler.jsonc`](./wrangler.jsonc) — Wrangler v4 Workers Static Assets config (`silan-app` production with custom domain `app.silan.io`, plus `env.preview` for staging tests).
- [`src/worker.ts`](./src/worker.ts) — Edge Worker handling `/healthz`, safe public `/runtime-config.json`, and security/cache headers around `env.ASSETS`.
- [`_headers`](./_headers) — Cloudflare Static Assets cache & security header rules.
- [`scripts/prepare-assets.mjs`](./scripts/prepare-assets.mjs) — Copies `apps/web/dist/` cleanly into `infra/web/dist/`, strips `.vite/`, stages `_headers`, and validates bundle integrity.

## Local Staging (Zero Secrets Required)

```bash
npm --prefix apps/web run build
node infra/web/scripts/prepare-assets.mjs --env preview
```

## Preview Deploy (Before Domain Cutover)

```bash
export CLOUDFLARE_ACCOUNT_ID="<your-cloudflare-account-id>"
export CLOUDFLARE_API_TOKEN="<your-cloudflare-api-token>"

node infra/web/scripts/prepare-assets.mjs --build --env preview
npx --yes wrangler@4 deploy \
  --config infra/web/wrangler.jsonc \
  --env preview \
  --var "CLERK_PUBLISHABLE_KEY:pk_live_..."
```

Verify the preview URL:

```bash
curl -fsS "https://<preview-host>/healthz"
curl -fsS "https://<preview-host>/runtime-config.json"
curl -fsSI "https://<preview-host>/" | grep -iE "cache-control|x-frame-options|x-content-type-options"
```

## Production Cutover (`app.silan.io`)

```bash
export CLOUDFLARE_ACCOUNT_ID="<your-cloudflare-account-id>"
export CLOUDFLARE_API_TOKEN="<your-cloudflare-api-token>"

node infra/web/scripts/prepare-assets.mjs --build --env production
npx --yes wrangler@4 deploy \
  --config infra/web/wrangler.jsonc \
  --var "CLERK_PUBLISHABLE_KEY:pk_live_..."
```

## GitHub Actions Release Integration

Production or preview deploys can also be triggered manually via `.github/workflows/release.yml` (`workflow_dispatch`) with:

- `dry_run: false`
- `deploy_web: true`
- `web_env: preview` (or `production` for `app.silan.io` cutover)

Required repository Secrets (never committed):

- `CLOUDFLARE_API_TOKEN` (Workers Scripts:Edit + Custom Domains / Zone DNS permissions for `silan.io`)
- `CLOUDFLARE_ACCOUNT_ID`

Optional repository Variables (public, non-secret):

- `CLERK_PUBLISHABLE_KEY` (`pk_live_...`)
- `SILAN_RELAY_URL` (defaults to `https://relay.silan.io`)
- `CLERK_JWT_TEMPLATE` (defaults to `silan-relay`)
