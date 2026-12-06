# Construir desde la raíz del repositorio (usa el package-lock.json compartido):
#   docker build -f servers/bookstack-write/Dockerfile -t mcp-bookstack-write .

# ---- Etapa 1: compilar el bundle ----
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY servers/bookstack-write/package.json servers/bookstack-write/
RUN npm ci --workspace=@quiiven/mcp-bookstack-write --include-workspace-root
COPY servers/bookstack-write/tsconfig.json servers/bookstack-write/
COPY servers/bookstack-write/src servers/bookstack-write/src
RUN npm run bundle --workspace=@quiiven/mcp-bookstack-write

# ---- Etapa 2: imagen final (solo Node + el bundle, sin node_modules) ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    MCP_TRANSPORT=http \
    PORT=3000 \
    HOST=0.0.0.0
COPY --from=build /repo/servers/bookstack-write/bundle/mcp-bookstack-write.mjs ./mcp-bookstack-write.mjs
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "mcp-bookstack-write.mjs"]
