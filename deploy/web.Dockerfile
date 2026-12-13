# Trust Drive web (Next.js standalone server).
#   docker build -f deploy/web.Dockerfile --build-arg API_INTERNAL_URL=http://api:4000 -t trust-drive-web .
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY packages/web-kit/package.json packages/web-kit/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @trust-drive/web... --filter @trust-drive/domain --filter @trust-drive/contracts
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/web ./apps/web
# The proxy target and the public media origin are baked into the Next.js build (rewrites/headers).
ARG API_INTERNAL_URL=http://api:4000
ARG NEXT_PUBLIC_MEDIA_ORIGIN=
ENV API_INTERNAL_URL=$API_INTERNAL_URL NEXT_PUBLIC_MEDIA_ORIGIN=$NEXT_PUBLIC_MEDIA_ORIGIN NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @trust-drive/domain --filter @trust-drive/contracts run build \
 && pnpm --filter @trust-drive/web run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
RUN groupadd --system app && useradd --system --gid app --home /app app
COPY --from=build --chown=app:app /app/apps/web/.next/standalone ./
COPY --from=build --chown=app:app /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=app:app /app/apps/web/public ./apps/web/public
USER app
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]
