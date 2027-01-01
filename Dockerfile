# syntax=docker/dockerfile:1
# Build speed: BuildKit cache mounts (npm, Next.js, apk) + deps layers keyed
# only on package files, so source-only changes never reinstall. Warm rebuild
# target: minutes, not ~30. Cold build still pays npm ci + next build once.
# Security floor: docker-cli pin below + base image refresh. `apk upgrade`
# is opt-in (APK_UPGRADE=1) because it busts the runner layer cache on every
# build; refresh the base instead: docker pull node:22-alpine weekly / in CI.

# ─── Stage 1: deps ────────────────────────────────────────────────────────────
FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/server-only/package.json packages/server-only/
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund

# ─── Stage 1b: prod-deps ──────────────────────────────────────────────────────
# The same install without the dev tree. The builder needs TypeScript, Vite and
# the rest; the runner needs none of it, and shipping it means shipping the
# esbuild binaries that drizzle-kit and vitest carry — the largest single source
# of vulnerabilities in the published image, for code that never runs.
FROM node:22-alpine AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/server-only/package.json packages/server-only/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# ─── Stage 1c: pty ────────────────────────────────────────────────────────────
# The terminal's native module. @lydell/node-pty only ships glibc builds, which
# cannot load on Alpine's musl (and segfault under gcompat), so the built-in
# terminal never worked in this image. Upstream node-pty, compiled here against
# musl, is the same N-API module and drops in where the fork looks for it.
FROM node:22-alpine AS pty
WORKDIR /pty
RUN --mount=type=cache,target=/var/cache/apk --mount=type=cache,target=/root/.npm \
    apk add python3 make g++ linux-headers && \
    npm init -y >/dev/null && \
    npm install --no-audit --no-fund --save-exact node-pty@1.1.0 && \
    cp node_modules/node-pty/build/Release/pty.node /pty/pty.node

# ─── Stage 2: builder ─────────────────────────────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_OUTPUT=standalone
# Dummy values so Next.js build doesn't fail on env validation
ENV DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder
ENV AUTH_SESSION_SECRET=placeholder-build-secret-32-chars-min

RUN --mount=type=cache,target=/app/.next/cache npm run build

# ─── Stage 3: runner ──────────────────────────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# Files on a NAS that stops answering each hold a thread; Node's default is four.
ENV UV_THREADPOOL_SIZE=64

# docker-cli / docker-cli-compose: the app shells out to `docker compose` to
# install and run every app. lsblk: the Monitor's Disks tab lists the host's
# disks with it (read-only in Docker). bash: scheduled tasks run the user's own
# scripts with it, as on a bare-metal install. libheif-tools: iPhone photos (HEIC).
# HA needs the OpenSSL CLI for node certificates and Python for native inventory.
#
# `apk upgrade` comes first because the node:22-alpine tag is rebuilt less often
# than Alpine ships security fixes: a freshly pulled base still carries the
# openssl libraries at the version that was current when the tag was built.
# The docker-cli floor (CVE-2024-7594) also changes this line, so CI's layer cache cannot serve an older one.
ARG APK_UPGRADE=0
RUN --mount=type=cache,target=/var/cache/apk \
    if [ "$APK_UPGRADE" = "1" ]; then apk upgrade; fi && \
    apk add git zip unzip 'docker-cli>=29.10.2-r0' docker-cli-compose lsblk bash libheif-tools openssl python3 && \
    openssl version && /usr/bin/python3 --version && \
    mkdir -p /DATA && mkdir -p -m 0700 /ha

# Nothing here runs npm: the entrypoint execs node directly, and the one feature
# that resolves `which npm` — factory reset — needs scripts/, which this image
# does not carry. The npm that ships in the base image brings its own bundled
# dependency tree (pacote, sigstore, tar, ip-address), so leaving it in place
# means shipping vulnerabilities for a tool the container never invokes.
RUN rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm \
           /usr/local/bin/npx \
           /usr/local/bin/corepack

# Next.js standalone output
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

# Server-side compiled output
COPY --from=builder /app/dist-server ./dist-server

# dbus-helper sidecar
COPY --from=builder /app/services/dbus-helper ./services/dbus-helper

# Runtime dependencies only — the server entry and the migrator resolve
# drizzle-orm, pg, ws and the rest from here.
COPY --from=prod-deps /app/node_modules ./node_modules
# npm installs this workspace dependency as a symlink. Do not depend on
# Turbopack tracing its target: the plain Node migration/server needs it.
COPY --from=builder /app/packages/server-only ./packages/server-only
RUN node -e 'require("server-only"); require("pg"); require("drizzle-orm/node-postgres/migrator"); require("next")'

# The musl build of the terminal module, where @lydell/node-pty-linux-<arch>
# looks first (build/Release), whichever architecture this image is built for.
COPY --from=pty /pty/pty.node /tmp/pty.node
RUN for dir in node_modules/@lydell/node-pty-linux-*; do \
      mkdir -p "$dir/build/Release" && cp /tmp/pty.node "$dir/build/Release/pty.node"; \
    done && rm /tmp/pty.node

# Versioned migrations, applied by dist-server/scripts/db-migrate.js at start-up
COPY --from=builder /app/drizzle ./drizzle

# HA source-inventory helper, spawned as scripts/ha-file-inventory.py from
# the working directory. Next standalone tracing does not carry scripts/,
# so without this copy every backup-computer copy in Docker failed at
# capture. Ship exactly this one helper, not all of scripts/.
COPY --from=builder /app/scripts/ha-file-inventory.py ./scripts/ha-file-inventory.py

# Entrypoint
COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x docker-entrypoint.sh

# Deliberately root, as the systemd unit of a bare-metal install: Homeio hands
# each app's data folder to the user that app runs as (chown), which only root
# may do. A process holding the Docker socket is root on the host anyway.

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=5 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1

CMD ["sh", "docker-entrypoint.sh"]
