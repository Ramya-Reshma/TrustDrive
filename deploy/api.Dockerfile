# Trust Drive API and worker (same image; the command picks the process).
#   docker build -f deploy/api.Dockerfile -t trust-drive-api .
#   API:      docker run trust-drive-api                      (node apps/api/dist/main.js)
#   Worker:   docker run trust-drive-api node apps/api/dist/worker.js
#   Migrate:  docker run trust-drive-api node apps/api/dist/scripts/migrate.js
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
# Manifests first so dependency install is cached across code changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @trust-drive/api... --filter @trust-drive/domain --filter @trust-drive/contracts
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
RUN pnpm --filter @trust-drive/domain --filter @trust-drive/contracts run build \
 && pnpm --filter @trust-drive/api run build \
 && pnpm prune --prod --filter @trust-drive/api... --filter @trust-drive/domain --filter @trust-drive/contracts || true

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
# Unprivileged user; the image holds no secrets (all configuration comes from the environment).
RUN groupadd --system app && useradd --system --gid app --home /app app
COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/package.json ./package.json
COPY --from=build --chown=app:app /app/packages/domain/package.json ./packages/domain/package.json
COPY --from=build --chown=app:app /app/packages/domain/dist ./packages/domain/dist
COPY --from=build --chown=app:app /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build --chown=app:app /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=app:app /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=app:app /app/apps/api/dist ./apps/api/dist
USER app
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/main.js"]
