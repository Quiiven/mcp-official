# Construir desde la raíz del repositorio (usa el package-lock.json compartido):
#   docker build -f servers/plugins-publish/Dockerfile -t mcp-plugins-publish .

# ---- Etapa 1: compilar el bundle ----
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY servers/plugins-publish/package.json servers/plugins-publish/
RUN npm ci --workspace=@quiiven/mcp-plugins-publish --include-workspace-root
COPY servers/plugins-publish/tsconfig.json servers/plugins-publish/
COPY servers/plugins-publish/src servers/plugins-publish/src
RUN npm run bundle --workspace=@quiiven/mcp-plugins-publish

# ---- Etapa 2: imagen final (solo Node + el bundle, sin node_modules) ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    MCP_TRANSPORT=http \
    PORT=3000 \
    HOST=0.0.0.0
COPY --from=build /repo/servers/plugins-publish/bundle/mcp-plugins-publish.mjs ./mcp-plugins-publish.mjs
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "mcp-plugins-publish.mjs"]
