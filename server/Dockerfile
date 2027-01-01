# Where the base images and npm packages come from: mirrors for a build without the international internet.
ARG DOCKER_MIRROR=docker.io/library
FROM ${DOCKER_MIRROR}/node:24-alpine
ARG NPM_REGISTRY=https://registry.npmjs.org/
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --registry="$NPM_REGISTRY" && npm cache clean --force
COPY src ./src
RUN mkdir -p /app/data/uploads && chown -R node:node /app/data
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1
CMD ["node", "src/index.js"]
