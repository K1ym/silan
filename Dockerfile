# syntax=docker/dockerfile:1.7
# Silan Agentic OS — VPS Self-Host Container Image (F-09.03)
# Multi-stage Node 24 slim build: non-root `silan` user, persistent `/data`, built-in `/health` probe.

FROM node:24-slim AS web-builder
WORKDIR /build

COPY package.json package-lock.json ./
COPY packages/contracts ./packages/contracts
COPY packages/ui/package.json packages/ui/package-lock.json ./packages/ui/
COPY apps/web/package.json apps/web/package-lock.json ./apps/web/

RUN npm --prefix packages/ui ci --no-audit --no-fund \
  && npm --prefix apps/web ci --no-audit --no-fund

COPY packages/ui ./packages/ui
COPY apps/web ./apps/web
COPY scripts/vite-cjk-fonts.ts ./scripts/vite-cjk-fonts.ts

RUN npm --prefix apps/web run build \
  && test -f /build/apps/web/dist/index.html

FROM node:24-slim AS runtime-deps
WORKDIR /deps

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-slim AS runtime
WORKDIR /app

# Install minimal runtime utilities:
# - tini: clean PID 1 signal forwarding (ensures SQLite WAL checkpoint & daemon shutdown on SIGTERM)
# - ripgrep & bubblewrap: local search & optional workspace sandbox isolation
# - ca-certificates: outbound HTTPS model/connector verification
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    tini \
    ripgrep \
    bubblewrap \
  && rm -rf /var/lib/apt/lists/*

# Dedicated non-root service account
RUN groupadd --gid 10001 silan \
  && useradd --uid 10001 --gid 10001 --home-dir /data --shell /usr/sbin/nologin --no-create-home silan \
  && mkdir -p /data /app/apps/web/dist \
  && chown -R silan:silan /data /app \
  && chmod 0700 /data

# Production dependencies & Ring-0..2 runtime code (matching scripts/build-npm-release.mjs)
COPY --chown=silan:silan package.json package-lock.json ./
COPY --from=runtime-deps --chown=silan:silan /deps/node_modules ./node_modules
COPY --chown=silan:silan packages/kernel ./packages/kernel
COPY --chown=silan:silan packages/vm ./packages/vm
COPY --chown=silan:silan packages/sandbox ./packages/sandbox
COPY --chown=silan:silan packages/contracts ./packages/contracts
COPY --chown=silan:silan packages/secrets ./packages/secrets
COPY --chown=silan:silan packages/memory ./packages/memory
COPY --chown=silan:silan packages/notes ./packages/notes
COPY --chown=silan:silan packages/cognition ./packages/cognition
COPY --chown=silan:silan packages/ports ./packages/ports
COPY --chown=silan:silan apps/daemon ./apps/daemon
COPY --chown=silan:silan apps/cli ./apps/cli
COPY --chown=silan:silan config ./config
COPY --from=web-builder --chown=silan:silan /build/apps/web/dist ./apps/web/dist

ENV NODE_ENV=production \
    SILAN_DATA_DIR=/data \
    SILAN_WEB_DIST=/app/apps/web/dist \
    SILAN_PORT=4731

VOLUME ["/data"]
EXPOSE 4731

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.SILAN_PORT || '4731') + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

USER silan

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/app/apps/cli/src/bin.ts", "daemon", "start", "--data-dir", "/data", "--host", "0.0.0.0", "--allow-non-loopback", "--port", "4731", "--web-dist", "/app/apps/web/dist"]
