# A Trust Drive website (Next.js standalone server). APP picks which one: partners-web, admin-web or web (customers).
#   docker build -f deploy/web.Dockerfile --build-arg APP=partners-web --build-arg API_INTERNAL_URL=http://api:4000 -t trust-drive-partners .
# Every site listens on port 3000 inside its container.
FROM node:22-bookworm-slim AS build
ARG APP=partners-web
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY packages/web-kit/package.json packages/web-kit/
COPY packages/partners-kit/package.json packages/partners-kit/
COPY apps/api/package.json apps/api/
COPY apps/$APP/package.json apps/$APP/
RUN pnpm install --frozen-lockfile --filter @trust-drive/$APP... --filter @trust-drive/domain --filter @trust-drive/contracts
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/$APP ./apps/$APP
# These are baked into the build: where /v1 is forwarded to, the sites' public addresses (links between them), and
# where photos are loaded from and uploaded to (space-separated origins: CDN, API, storage).
ARG API_INTERNAL_URL=http://api:4000
ARG TRUSTDRIVE_URL=
ARG PARTNERS_URL=
ARG ADMIN_URL=
ARG NEXT_PUBLIC_MEDIA_ORIGIN=
ENV API_INTERNAL_URL=$API_INTERNAL_URL TRUSTDRIVE_URL=$TRUSTDRIVE_URL PARTNERS_URL=$PARTNERS_URL ADMIN_URL=$ADMIN_URL \
    NEXT_PUBLIC_MEDIA_ORIGIN=$NEXT_PUBLIC_MEDIA_ORIGIN NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @trust-drive/domain --filter @trust-drive/contracts run build \
 && pnpm --filter @trust-drive/$APP run build

FROM node:22-bookworm-slim AS runtime
ARG APP=partners-web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 APP=$APP
WORKDIR /app
RUN groupadd --system app && useradd --system --gid app --home /app app
COPY --from=build --chown=app:app /app/apps/$APP/.next/standalone ./
COPY --from=build --chown=app:app /app/apps/$APP/.next/static ./apps/$APP/.next/static
COPY --from=build --chown=app:app /app/apps/$APP/public ./apps/$APP/public
USER app
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "exec node apps/$APP/server.js"]
