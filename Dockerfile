# syntax=docker/dockerfile:1
# Pinned Node 22.23.4 linux/amd64 manifest, fetched 2026-10-26.
FROM node:22.23.4-bookworm-slim@sha256:ea11b74b986d520137cdef9a5346e447a00f275ecc4abc0055b7151226231e09 AS build

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# better-sqlite3 is installed and compiled (when no matching prebuild is available)
# inside the image, never against host Node headers or libraries.
RUN apt-get update \
    && apt-get install --no-install-recommends -y python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Initialize the throwaway build database before Next's parallel route workers
# open it, avoiding concurrent transitions to WAL on a brand-new database.
RUN npm run db:migrate \
    && npm run build \
    && rm -rf .next/cache \
    && npm prune --omit=dev

FROM node:22.23.4-bookworm-slim@sha256:ea11b74b986d520137cdef9a5346e447a00f275ecc4abc0055b7151226231e09 AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1

COPY --chown=node:node --from=build /app/package.json ./
# next start loads this at runtime, including the story-upload proxy body limit.
COPY --chown=node:node --from=build /app/next.config.ts ./
COPY --chown=node:node --from=build /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/.next ./.next
COPY --chown=node:node --from=build /app/public ./public

# The official Node image's node account is UID/GID 1000. This directory also
# provides a safe target before the persistent bind mount is attached.
RUN mkdir -m 0700 data && chown node:node data

USER node
EXPOSE 3001
CMD ["node_modules/.bin/next", "start", "--hostname", "0.0.0.0", "--port", "3001"]
