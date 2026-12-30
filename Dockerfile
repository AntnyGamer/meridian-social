# Multi-stage build — runs cleanly on both linux/amd64 and linux/arm64 (Oracle Cloud A1)
# Zero native C++ compilation required (uses Node.js 24 built-in node:sqlite & node:crypto)

FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY tsconfig.json tsconfig.web.json vite.config.ts ./
COPY server ./server
COPY web ./web

RUN npm run build

FROM node:24-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4100 \
    DATA_DIR=/data

# Create non-root runtime user and persistent data directories
RUN groupadd --system meridian && useradd --system --gid meridian --home /app meridian \
    && mkdir -p /data/media /data/backups \
    && chown -R meridian:meridian /data /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
    && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/docs ./docs

USER meridian

VOLUME ["/data"]
EXPOSE 4100

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4100) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server/index.js"]
