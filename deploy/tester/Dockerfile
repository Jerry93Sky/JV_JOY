FROM node:24.13.0-bookworm-slim@sha256:4660b1ca8b28d6d1906fd644abe34b2ed81d15434d26d845ef0aced307cf4b6f AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
RUN npm install --global pnpm@11.25.0
WORKDIR /workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/frontend/package.json apps/frontend/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile
COPY packages/shared packages/shared
COPY apps/backend apps/backend
COPY apps/frontend apps/frontend
RUN pnpm --filter backend exec prisma generate && pnpm build:backend && pnpm build:frontend \
    && pnpm --filter backend --prod deploy --legacy /opt/backend
# Use the generated client from the same Debian/OpenSSL platform as the final image.
RUN set -eu; \
    source=$(cd /workspace/apps/backend && node -p "require('node:path').dirname(require.resolve('@prisma/client/package.json'))"); \
    target=$(cd /opt/backend && node -p "require('node:path').dirname(require.resolve('@prisma/client/package.json'))"); \
    mkdir -p "$target/../../.prisma"; \
    cp -a "$source/../../.prisma/client" "$target/../../.prisma/"; \
    cp -a /workspace/apps/backend/dist /opt/backend/compiled; \
    cp -a /workspace/apps/backend/prisma /opt/backend/db; \
    cd /opt/backend; node -e "new (require('@prisma/client').PrismaClient)();require('@bms/shared')"
RUN npm install --prefix /opt/maintenance --omit=dev --no-audit --no-fund prisma@5.22.0

FROM base AS runtime
ARG REVISION
LABEL org.opencontainers.image.source="https://github.com/Jerry93Sky/JV_JOY" \
      org.opencontainers.image.revision="$REVISION"
ENV NODE_ENV=production PORT=3001 BMS_UPLOAD_DIR=/var/lib/jvjoy/uploads
WORKDIR /opt/backend
COPY --from=build /opt/backend/node_modules ./node_modules
COPY --from=build /opt/backend/compiled ./dist
COPY --from=build /opt/backend/db ./prisma
COPY --from=build /workspace/apps/frontend/dist /opt/frontend/dist
COPY --from=build /opt/maintenance/node_modules /opt/maintenance/node_modules
COPY deploy/tester/initialize.mjs ./initialize.mjs
RUN install -d -m 0750 -o node -g node /var/lib/jvjoy/uploads
USER node
EXPOSE 3001
CMD ["node", "dist/apps/backend/src/index.js"]
