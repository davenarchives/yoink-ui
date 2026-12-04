# Production Docker image for YoinkUI Capture Server (Playwright + Chromium pre-installed)
FROM mcr.microsoft.com/playwright:v1.51.1-noble

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/schema/package.json packages/schema/tsconfig.json ./packages/schema/
COPY packages/capture-server/package.json packages/capture-server/tsconfig.json ./packages/capture-server/

# Install only dependencies needed for schema + capture-server
RUN npm ci --workspace=@ui-figma/schema --workspace=@ui-figma/capture-server --include-workspace-root

# Copy source and compile TypeScript
COPY packages/schema/src ./packages/schema/src
COPY packages/capture-server/src ./packages/capture-server/src

RUN npm run build -w @ui-figma/schema && npm run build -w @ui-figma/capture-server

ENV NODE_ENV=production
ENV PORT=4000
ENV YOINKUI_CLOUD_MODE=true
ENV MAX_CONCURRENT_CAPTURES=2
ENV RATE_LIMIT_MAX=25

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:' + (process.env.PORT || 4000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "packages/capture-server/dist/index.js"]
