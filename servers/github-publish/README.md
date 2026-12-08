# mcp-github-publish

Servidor MCP para **publicar cambios en GitHub con Gitflow**: hace commits en una rama de trabajo y
abre un pull request hacia `test`. Una persona lo revisa y lo integra; el MCP no hace merge en `test`.
Funciona en dos modos, **stdio** (local) y **http** (remoto).

    test ──► feature/<nombre> o fix/<nombre> ──► commits ──► pull request ──► test

| Herramienta | Qué hace |
|---|---|
| `get_test_status` | Commit actual de `test` y diferencia con la rama principal |
| `create_test_branch` | Crea `test` desde la rama principal, solo si no existe |
| `read_path` | Lee un archivo o lista una carpeta de `test` o de una rama de trabajo |
| `create_branch` | Crea una rama de trabajo desde `test` |
| `commit_files` | Crea, reemplaza o borra archivos en la rama de trabajo con un solo commit |
| `update_branch` | Trae a la rama de trabajo lo último de `test` |
| `open_pull_request` | Abre el pull request hacia `test`, o devuelve el que ya está abierto |

## Protección

1. Solo se hacen commits en ramas `feature/` y `fix/`; los pull requests siempre apuntan a `test`.
   Lo único que se hace sobre `test` es crearla si no existe.
2. No hay herramientas para integrar pull requests ni para borrar ramas.
3. Solo se accede a los repositorios de `GITHUB_REPOS`.
4. Nunca se usa `force`; si la rama cambió después de leerla, no se hace el commit.
5. `commit_files` rechaza automatizaciones de `.github`, archivos `.env`, claves y credenciales
   reconocibles.
6. El token de GitHub vive en el servidor y no se devuelve al cliente.
7. Cada cambio queda en el log (`"audit"`).

Los commits y pull requests aparecen a nombre del dueño del token, y GitHub no deja que alguien apruebe
su propio pull request. Conviene que el token sea de una cuenta de servicio.

GitHub no permite limitar un token a una rama. Protege `main`, `develop` y `test` con reglas que
exijan pull request y que la cuenta del token no pueda omitir.

## Token de GitHub

En GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens**.

- **Resource owner:** Quiiven
- **Repository access:** Only select repositories, los mismos de `GITHUB_REPOS`
- **Permissions:** Contents y Pull requests, ambos *Read and write* (Metadata se agrega solo).
  Ningún otro, en especial **no** *Workflows* ni *Administration*.
- **Expiration:** 90 días o menos

Si la organización lo exige, un administrador debe aprobar el token.

## Modo local (stdio)

    npm install                   # desde la raíz del repositorio
    npm run bundle -w @quiiven/mcp-github-publish
    read -rs GITHUB_TOKEN && export GITHUB_TOKEN     # pega el token; no queda en el historial
    claude mcp add github-publish --scope local \
      --env 'GITHUB_TOKEN=${GITHUB_TOKEN}' --env GITHUB_REPOS=Quiiven/mi-repo \
      -- node /ruta/mcp-official/servers/github-publish/bundle/mcp-github-publish.mjs

`GITHUB_TOKEN` debe estar definido en el entorno cada vez que se abre Claude Code.

## Despliegue en un VPS

Corre en el mismo VPS y dominio que el [servidor de lectura](../bookstack), que debe estar levantado:
su Caddy publica este servidor en `/github-publish`.

    cd mcp-official/servers/github-publish/deploy
    cp .env.example .env
    openssl rand -hex 32          # token de acceso al MCP, uno por persona
    nano .env                     # GITHUB_TOKEN, GITHUB_REPOS y MCP_AUTH_TOKENS
    docker compose up -d --build

La primera vez, recarga el Caddy del servidor de lectura para que tome la ruta nueva:

    cd ../../bookstack/deploy && docker compose restart caddy

Comprueba y conecta Claude Code:

    curl https://mcp.tudominio.com/github-publish/health
    claude mcp add --transport http github-publish https://mcp.tudominio.com/github-publish \
      --header "Authorization: Bearer TU_TOKEN_MCP"

`TU_TOKEN_MCP` es uno de `MCP_AUTH_TOKENS`, no el token de GitHub.

### Instancia del equipo de IT

Todo token de `MCP_AUTH_TOKENS` da acceso a todos los repositorios de `GITHUB_REPOS`. Por eso los
repositorios restringidos van en una segunda instancia, con tokens propios en `.env.it`:

| Instancia | Ruta | Archivos | Repositorios |
|---|---|---|---|
| Empresa | `/github-publish` | `docker-compose.yml`, `.env` | Abiertos a la empresa |
| IT | `/github-publish-it` | `docker-compose.it.yml`, `.env.it` | Solo del equipo de IT |

    cp .env.example .env.it && chmod 600 .env.it
    nano .env.it                  # otro GITHUB_TOKEN y otros MCP_AUTH_TOKENS, uno por persona
    docker compose -f docker-compose.it.yml up -d --build

No reutilices tokens entre instancias ni pongas repositorios de IT en el `.env` de la empresa.

## Desarrollo

    npm run typecheck -w @quiiven/mcp-github-publish
    npm test -w @quiiven/mcp-github-publish          # usa un GitHub simulado, no necesita token
    docker build -f servers/github-publish/Dockerfile -t mcp-github-publish .
