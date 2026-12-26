# syntax=docker/dockerfile:1
# Builds one deployable package and only the workspaces it depends on, plus the web app it serves.
#   docker build -t terminus .                                          # hosted edition (default)
#   docker build --build-arg PACKAGE=@terminus/edition-<name> --build-arg APP_DIR=editions/<name> -t <name> .   # another edition
# The brand (BRAND_* env vars) is read at runtime, so the same build serves any brand; see packages/config/src/brand.ts.
#   docker build --build-arg PACKAGE=@terminus/api --build-arg APP_DIR=apps/api -t terminus-core .
# Behind a TLS-intercepting proxy, pass its CA: --secret id=ca,src=/path/to/ca.crt
ARG BUN_IMAGE=oven/bun:1.4.4-alpine

FROM ${BUN_IMAGE} AS prune
WORKDIR /src
ARG PACKAGE=@terminus/edition-hosted
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    bun add --global turbo@2.11.7
COPY . .
# The server and the web app are pruned apart: the runtime image installs only the server's dependencies.
RUN turbo prune "$PACKAGE" --docker --out-dir /out && \
    turbo prune @terminus/web --docker --out-dir /web

# Builds the web app (vite build); only its dist reaches the runtime image.
FROM ${BUN_IMAGE} AS web
WORKDIR /app
COPY --from=prune /web/json/ .
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    bun install --frozen-lockfile
COPY --from=prune /web/full/ .
RUN cd apps/web && bun run build

FROM ${BUN_IMAGE} AS deps
WORKDIR /app
COPY --from=prune /out/json/ .
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    bun install --frozen-lockfile --production

FROM ${BUN_IMAGE}
WORKDIR /app
ARG APP_DIR=editions/hosted
ENV NODE_ENV=production PORT=3000 APP_DIR=${APP_DIR} WEB_DIST=/app/apps/web/dist
COPY --from=deps /app/ .
COPY --from=prune /out/full/ .
COPY --from=web /app/apps/web/dist/ ./apps/web/dist/
# Local uploads (when no S3 bucket is configured); mount a volume here.
RUN mkdir -p /data/uploads && chown bun:bun /data/uploads
ENV UPLOAD_DIR=/data/uploads
USER bun
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
# Same image runs the API and web app (default), the outbox worker (`worker`), migrations (`migrate`) and the admin CLI
# (`admin <command> …`; arguments after the script name are passed to it).
ENTRYPOINT ["sh", "-c", "cd \"$APP_DIR\" && exec bun run \"${0:-start}\" \"$@\""]
CMD ["start"]
