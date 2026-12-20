# The production image of the program (spec 18, "one container image promoted from staging to production as it is").
# One image runs both roles: the platform (`node src/main.ts`, which also runs its background timers: the outbox, the
# mail, expiry, retention, the build success check) and, when the owner wants it, a second copy for the same code
# (the timers are safe beside each other: every one claims its work with a lock).
#
#   docker build -t arabfy-app:$(git rev-parse --short HEAD) .
#
# What the image holds: the source (Node 24 runs TypeScript itself, no build step), the compiled panel and admin
# console, the merchant page, the base theme, the event schemas and the migrations. What it does NOT hold: any secret,
# any .env file, any test. Secrets come in as environment variables at start (docs/ops/env.md).
#
# Chromium is inside because the theme gate drives a real browser (checks b7 and b8) in the program's own process:
# the runtime stage is the Playwright release the repository pins, with Node 24 over its Node 22 (docker/browser).
FROM node:24 AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
# The whole dependency tree, from the lock file: `playwright` is a devDependency today, and the gate needs it at runtime.
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY apps ./apps
COPY src ./src
RUN pnpm build:panel && pnpm build:admin

FROM node:24-slim AS node24

FROM mcr.microsoft.com/playwright:v1.49.1-jammy AS runtime
COPY --from=node24 /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY db ./db
COPY themes ./themes
COPY docs/design/events ./docs/design/events
COPY apps/web ./apps/web
COPY --from=build /app/apps/panel/dist ./apps/panel/dist
COPY --from=build /app/apps/admin/dist ./apps/admin/dist
# The folder uploaded pictures live in is a volume; the program runs as an unprivileged user that owns it.
RUN mkdir -p /data/media && chown -R pwuser:pwuser /data
USER pwuser
ENV MEDIA_DIR=/data/media
VOLUME ["/data/media"]
# Alive means the process answers; the orchestrator also reads /readyz (spec 18). CORE_ADDRESS is the address the
# program listens on (never a wildcard), so the check asks that address.
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=4 \
  CMD node -e "fetch('http://'+process.env.CORE_ADDRESS+':'+(process.env.APP_PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/main.ts"]
