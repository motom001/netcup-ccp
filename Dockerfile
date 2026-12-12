# netcup-ccp: the panel in one small container. Build: docker build -t netcup-ccp .
# The panel never runs as root: deploy/entry.sh starts as root only to pick the user (PUID/PGID, else the owner of
# the mounted data folder, else 1000:1000) and take over what root owns there, then drops to that user for good.
# Works with a read-only root file system and keeps nothing unless DATA_DIR (or a mounted /data) is there.

FROM node:25-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:25-alpine
ARG VERSION=""
ENV NODE_ENV=production \
    APP_VERSION=${VERSION} \
    PORT=8080
RUN apk add --no-cache tini setpriv
WORKDIR /app
COPY --chmod=755 deploy/entry.sh /usr/local/bin/netcup-ccp-entry
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# No USER on purpose (as in Ablago): the entry needs root for a moment to take over the data folder.
# "docker run --user" still works; then the entry changes nothing.
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/netcup-ccp-entry"]
CMD ["node", "dist/server/main.js"]
