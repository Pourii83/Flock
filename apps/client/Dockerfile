# Where the base images and npm packages come from: mirrors for a build without the international internet.
ARG DOCKER_MIRROR=docker.io/library

# ---- build the PWA with Expo (React Native Web) ----
# The output is static files, so this stage runs on the build machine, not under emulation.
FROM --platform=$BUILDPLATFORM ${DOCKER_MIRROR}/node:24-bookworm-slim AS build
ARG NPM_REGISTRY=https://registry.npmjs.org/
WORKDIR /app
COPY package.json package-lock.json ./
# postinstall applies these (patch-package).
COPY patches ./patches
RUN npm ci --registry="$NPM_REGISTRY"
COPY . .
# Empty = same origin; nginx proxies /api and /socket.io to the server container.
ARG EXPO_PUBLIC_API_URL=
ENV EXPO_PUBLIC_API_URL=$EXPO_PUBLIC_API_URL \
    EXPO_NO_TELEMETRY=1 \
    EXPO_OFFLINE=1
RUN npx expo export --platform web --output-dir dist

# ---- serve with nginx ----
FROM ${DOCKER_MIRROR}/nginx:1.29-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/snippets/flock-security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
