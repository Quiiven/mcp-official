# mcp-plugins-publish

Servidor MCP para **publicar skills** en el repositorio de plugins: abre un pull request hacia `draft` y una
persona lo revisa y lo integra. Para buscarlas y leerlas está [plugins-read](../plugins-read).
Funciona en dos modos, **stdio** (local) y **http** (remoto).

    draft ──► feature/<skill> o fix/<skill> ──► commit ──► pull request ──► draft

| Herramienta | Qué hace |
|---|---|
| `get_publish_status` | Indica de qué rama partir, su `head_sha` y el pull request abierto |
| `publish_skill` | Crea o actualiza una skill y abre el pull request hacia `draft` |

Para actualizar una skill se necesita también `plugins-read`, que lee su contenido actual.

## Protección

1. Solo se hacen commits en ramas `feature/` y `fix/`; los pull requests siempre apuntan a `draft`.
   No hay herramientas para integrarlos ni para borrar ramas o skills.
2. Solo se escribe en la carpeta de la skill. Con un plugin nuevo, también en su `plugin.json` y en
   `.claude-plugin/marketplace.json`, que genera el servidor.
3. Nunca se usa `force`; si la rama cambió después de leerla, no se hace el commit.
4. Se valida `SKILL.md` con la [especificación Agent Skills](https://agentskills.io/specification) y se
   rechazan archivos `.env`, claves y credenciales reconocibles.
5. El token de GitHub vive en el servidor y no se devuelve al cliente. Cada cambio queda en el log (`"audit"`).

Da un token de `MCP_AUTH_TOKENS` solo a quien deba publicar. Los pull requests aparecen a nombre del dueño
del token de GitHub, que no puede aprobarlos: conviene una cuenta de servicio. Protege `main` y `draft`
con reglas que exijan pull request.

## Token de GitHub

Fine-grained, con acceso **solo al repositorio de plugins**: Contents y Pull requests, ambos
*Read and write*. Ningún otro permiso. Expiración de 90 días o menos.

## Modo local (stdio)

    npm install                   # desde la raíz del repositorio
    npm run bundle -w @quiiven/mcp-plugins-publish
    read -rs GITHUB_TOKEN && export GITHUB_TOKEN     # pega el token; no queda en el historial
    claude mcp add plugins-publish --scope local \
      --env 'GITHUB_TOKEN=${GITHUB_TOKEN}' --env GITHUB_REPO=Quiiven/mi-repo \
      -- node /ruta/mcp-official/servers/plugins-publish/bundle/mcp-plugins-publish.mjs

## Despliegue en un VPS

Corre en el mismo VPS y dominio que el [servidor de lectura](../bookstack), que debe estar levantado:
su Caddy publica este servidor en `/plugins-publish`.

    cd mcp-official/servers/plugins-publish/deploy
    cp .env.example .env && chmod 600 .env
    openssl rand -hex 32          # token de acceso al MCP, uno por persona
    nano .env                     # GITHUB_TOKEN, GITHUB_REPO y MCP_AUTH_TOKENS
    docker compose up -d --build
    cd ../../bookstack/deploy && docker compose up -d --no-deps --force-recreate caddy   # solo la primera vez
    curl https://mcp.tudominio.com/plugins-publish/health

## Desarrollo

    npm run typecheck -w @quiiven/mcp-plugins-publish
    npm test -w @quiiven/mcp-plugins-publish          # usa un GitHub simulado, no necesita token
    docker build -f servers/plugins-publish/Dockerfile -t mcp-plugins-publish .
