# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1 — build the Angular frontend
# ---------------------------------------------------------------------------
FROM node:24-alpine AS frontend-build

WORKDIR /build/frontend

# Copy manifests first so dependency layers cache independently of source edits.
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./
RUN npm run build -- --configuration production


# ---------------------------------------------------------------------------
# Stage 2 — production dependencies for the backend
# ---------------------------------------------------------------------------
FROM node:24-alpine AS backend-deps

WORKDIR /build/backend

COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev


# ---------------------------------------------------------------------------
# Stage 3 — runtime image
# ---------------------------------------------------------------------------
FROM node:24-alpine AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/app/data/skim.db \
    STATIC_DIR=/app/static

WORKDIR /app

# Dumb-init forwards SIGTERM to node so `docker stop` shuts down promptly
# instead of waiting out the 10s kill timeout.
RUN apk add --no-cache dumb-init

COPY --from=backend-deps /build/backend/node_modules ./node_modules
COPY backend/package.json ./
COPY backend/src ./src
COPY --from=frontend-build /build/frontend/dist/frontend/browser ./static

# The database lives on a volume, not in the image layer.
RUN mkdir -p /app/data && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "src/server.js"]
