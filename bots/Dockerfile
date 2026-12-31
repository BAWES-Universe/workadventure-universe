# protobuf build
FROM node:20.18-bookworm-slim AS proto-builder
WORKDIR /usr/src
COPY messages/package-lock.json messages/package.json ./
RUN npm ci
COPY messages .
COPY libs ./../libs
RUN npm run tag-version && npm run ts-proto

# main stage
FROM node:20.18-bookworm-slim

# curl for the healthcheck; ffmpeg measures a voice note's real length before anything is paid and writes the copy a hearing
# provider gets (bots/voice/NoteLength.ts); prlimit (util-linux) bounds it
RUN apt-get update && apt-get install -y curl && apt-get install -y --no-install-recommends util-linux ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

# Copy root package files
COPY package.json package-lock.json ./

# Copy all workspace package.json files (needed for npm to recognize workspaces)
COPY play/package.json play/package.json
COPY back/package.json back/package.json
COPY map-storage/package.json map-storage/package.json
COPY bots/package.json bots/package.json
COPY libs/messages/package.json libs/messages/package.json
COPY libs/map-editor/package.json libs/map-editor/package.json

# Copy libs (needed for workspace dependencies to resolve)
COPY libs ./libs

# Copy generated protobuf files from proto-builder
# The proto files are generated in ../libs/messages/src/ts-proto-generated (relative to /usr/src)
COPY --from=proto-builder /usr/libs/messages/src/ts-proto-generated ./libs/messages/src/ts-proto-generated

# IMPORTANT: Override ApiVersion.ts with the generated one from proto-builder
# This ensures bot-server uses the same hash that was generated during build
# The proto-builder runs 'npm run tag-version' which generates the hash
COPY --from=proto-builder /usr/libs/messages/src/JsonMessages/ApiVersion.ts ./libs/messages/src/JsonMessages/ApiVersion.ts

# Install all workspace dependencies (this resolves workspace:* protocol)
# We install with dev dependencies to get ts-node for running TypeScript
# Also install @sentry/node at root level since bots is NOT in root workspace
# linkedom's CJS build requires('css-select'), but npm nests ESM-only
# css-select@7 under its node_modules. Remove it so resolution falls back
# to the root-hoisted CJS build (css-select@5 via cheerio's dep tree).
RUN npm ci && npm install @sentry/node@^10.56.0 posthog-node@^4.0.0 && rm -rf node_modules/linkedom/node_modules/css-select

# Copy bots source
COPY bots ./bots
COPY bots/tsconfig.json ./bots/tsconfig.json

WORKDIR /usr/src/app/bots

# Build just the disposable reader and its dependencies once. A plain checkout uses parserChild.cjs.
RUN command -v prlimit && ../node_modules/.bin/tsc -p tsconfig.parser.json && test -s dist/parser/bots/services/filereading/parserChild.js

# Expose REST API port
EXPOSE 3001

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD curl -f http://localhost:3001/health || exit 1

# Install ts-node and tsx globally for running TypeScript
RUN npm install -g ts-node tsx
# Baked release identity (RELEASE_VERSION). Deliberately the last thing before USER/CMD:
# a build arg invalidates the layer cache from its first use and this value changes on every
# release, so anything placed after it would be rebuilt every time.
ARG RELEASE_VERSION=""
ENV RELEASE_VERSION=$RELEASE_VERSION

# Default to production start command (can be overridden in docker-compose)
# Note: In dev mode, docker-compose overrides this with "npm run dev" which uses tsx watch
CMD ["npm", "run", "start"]
