# Presign web app and API as one container, for self-hosting (plan A3-20; docs/self-host.md). The hosted deployments
# run on Vercel and do not use this file. Watchtower has its own image (Dockerfile.watchtower).
#
# Settings come from the environment at run time (docs/self-host.md); nothing secret is built into the image
# (.dockerignore keeps environment files out). CI builds this image and checks that it starts (.github/workflows/ci.yml).
#
# Base image pinned by digest, the same as Dockerfile.watchtower: node:24.22.3-slim, which includes the fix for
# CVE-2026-111497 (audit 2026-10-18, CI-005). Update both deliberately.
FROM node:24.22.3-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# Dependencies first, from the lockfile exactly; no package install scripts run.
COPY package.json package-lock.json ./
COPY vendor ./vendor
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && chown -R node:node /app/.next
ENV NODE_ENV=production
# Not root: the image's built-in `node` user (uid 1000).
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "node_modules/next/dist/bin/next", "start", "-p", "3000"]
