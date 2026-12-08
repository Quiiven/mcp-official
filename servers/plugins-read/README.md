# mcp-plugins-read

Servidor MCP de **solo lectura** para buscar y usar las skills del repositorio de plugins. Para publicarlas
está [plugins-publish](../plugins-publish). Funciona en dos modos, **stdio** (local) y **http** (remoto).

| Herramienta | Qué hace |
|---|---|
| `search_skills` | Busca skills por palabras, o las lista todas |
| `get_skill` | Devuelve `SKILL.md`, la lista de archivos y el `head_sha` de la rama |
| `read_skill_files` | Devuelve el contenido de los archivos, para usarlos o instalar la skill |

Se lee `main` (lo publicado) salvo que se pida `draft` o una rama `feature/` o `fix/`. El servidor entrega
los archivos; instalarlos depende de cada aplicación. Solo maneja archivos de texto.

## Protección

1. Solo se hacen peticiones `GET` a GitHub, y el token es de solo lectura.
2. Solo se entregan archivos de las carpetas de skills, en un único repositorio (`GITHUB_REPO`).
3. El token de GitHub vive en el servidor y no se devuelve al cliente.

## Token de GitHub

Fine-grained, con acceso **solo al repositorio de plugins**: Contents *Read-only*. Ningún otro permiso.
Expiración de 90 días o menos. No uses el mismo token que en `plugins-publish`.

## Modo local (stdio)

    npm install                   # desde la raíz del repositorio
    npm run bundle -w @quiiven/mcp-plugins-read
    read -rs GITHUB_TOKEN && export GITHUB_TOKEN     # pega el token; no queda en el historial
    claude mcp add plugins-read --scope local \
      --env 'GITHUB_TOKEN=${GITHUB_TOKEN}' --env GITHUB_REPO=Quiiven/mi-repo \
      -- node /ruta/mcp-official/servers/plugins-read/bundle/mcp-plugins-read.mjs

## Despliegue en un VPS

Corre en el mismo VPS y dominio que el [servidor de lectura](../bookstack), que debe estar levantado:
su Caddy publica este servidor en `/plugins-read`.

    cd mcp-official/servers/plugins-read/deploy
    cp .env.example .env && chmod 600 .env
    openssl rand -hex 32          # token de acceso al MCP, uno por persona
    nano .env                     # GITHUB_TOKEN, GITHUB_REPO y MCP_AUTH_TOKENS
    docker compose up -d --build
    cd ../../bookstack/deploy && docker compose up -d --no-deps --force-recreate caddy   # solo la primera vez
    curl https://mcp.tudominio.com/plugins-read/health

## Desarrollo

    npm run typecheck -w @quiiven/mcp-plugins-read
    npm test -w @quiiven/mcp-plugins-read          # usa un GitHub simulado, no necesita token
    docker build -f servers/plugins-read/Dockerfile -t mcp-plugins-read .
