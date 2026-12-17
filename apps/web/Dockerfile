# syntax=docker/dockerfile:1.7
# Build from the repository root:  docker build -f apps/web/Dockerfile .

ARG NODE_VERSION=22-alpine

FROM node:${NODE_VERSION} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --include-workspace-root=false --no-audit --no-fund
COPY apps/web apps/web
RUN npm run build --workspace apps/web

# Static files served by unprivileged nginx (non-root). The config is a template rendered at
# start-up, so the port ($PORT, e.g. on Railway) and the API address are runtime settings.
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runner
ENV PORT=8080 \
    API_UPSTREAM=http://api:4700 \
    NGINX_ENVSUBST_FILTER="^(PORT|API_UPSTREAM)$"
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- "http://127.0.0.1:${PORT}/health" >/dev/null || exit 1
