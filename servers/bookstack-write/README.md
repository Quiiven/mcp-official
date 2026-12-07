# mcp-bookstack-write

Servidor MCP de **escritura** para crear y editar el contenido de BookStack guardado en PostgreSQL.
Complementa a [mcp-bookstack](../bookstack), que es de solo lectura: son procesos, roles de base
de datos y tokens independientes. Para buscar y leer se usa aquel; este solo escribe.

Funciona en los mismos dos modos, **stdio** (local) y **http** (remoto), y solo accede a tres tablas:
`qs_bookstack_books`, `qs_bookstack_chapters` y `qs_bookstack_pages`.

| Herramienta | Qué hace |
|---|---|
| `create_book` / `update_book` | Crea un libro / cambia su nombre, descripción o usuario asignado |
| `create_chapter` / `update_chapter` | Crea un capítulo / cambia su nombre o descripción |
| `create_page` / `update_page` | Crea una página / cambia su título, descripción o contenido |
| `append_to_page` | Agrega contenido al final de una página |

No hay herramientas para borrar. Al renombrar, el slug no cambia, para no romper enlaces.

## Protección

1. No hay SQL libre: consultas parametrizadas sobre las tres tablas, sin `DELETE`.
2. Rol de base de datos con `SELECT`, `INSERT` y `UPDATE` únicamente sobre las tres tablas.
3. Cada operación es una transacción: se aplica completa o no se aplica.
4. El HTML se limpia antes de guardarlo (sin scripts, estilos, iframes ni eventos).
5. Los libros privados y los borradores no se pueden modificar.
6. `update_page` no reemplaza una página con imágenes salvo que se pida con `discard_media`.
7. Los errores de la base no se devuelven al cliente y cada cambio queda en el log (`"audit"`).

## Consideraciones

- **Se escribe en PostgreSQL, no en la API de BookStack.** Si otro proceso sincroniza esas tablas
  desde BookStack, puede sobrescribir los cambios.
- **IDs:** si la columna `id` no tiene valor por defecto, se asigna el mayor existente más uno. Si
  además los IDs vienen de BookStack, un registro nuevo de BookStack puede chocar con uno creado aquí.
- **No hay historial:** reemplazar el contenido de una página no se puede deshacer.

## Base de datos

Crea, como superusuario, un rol `mcp_bookstack_write` con permiso de conexión y `SELECT`, `INSERT`
y `UPDATE` sobre las tres tablas. El script no se versiona; pídelo al equipo de Tecnología.

## Despliegue en un VPS

Corre en el mismo VPS y dominio que el [servidor de lectura](../bookstack), que debe estar levantado:
su Caddy publica este servidor en `/knowledge-write`.

    cd mcp-official/servers/bookstack-write/deploy
    cp .env.example .env
    openssl rand -hex 32          # tokens distintos a los del servidor de lectura
    nano .env                     # DATABASE_URL y MCP_AUTH_TOKENS
    docker compose up -d --build

Si Postgres corre en el mismo VPS fuera de Docker, aplica lo indicado en el README del servidor de
lectura (`extra_hosts` y `pg_hba.conf`) también para este servicio y el rol `mcp_bookstack_write`.

La primera vez, recarga el Caddy del servidor de lectura para que tome la ruta nueva:

    cd ../../bookstack/deploy && docker compose restart caddy

Comprueba y conecta Claude Code:

    curl https://mcp.tudominio.com/knowledge-write/health
    claude mcp add --transport http bookstack-write https://mcp.tudominio.com/knowledge-write \
      --header "Authorization: Bearer TU_TOKEN"

## Modo local (stdio)

    npm install                   # desde la raíz del repositorio
    npm run bundle -w @quiiven/mcp-bookstack-write
    claude mcp add bookstack-write --scope local \
      --env DATABASE_URL=postgres://mcp_bookstack_write:CLAVE@localhost:5432/mi_base \
      -- node /ruta/mcp-official/servers/bookstack-write/bundle/mcp-bookstack-write.mjs

## Desarrollo

    npm run typecheck -w @quiiven/mcp-bookstack-write
    npm run bundle -w @quiiven/mcp-bookstack-write
    docker build -f servers/bookstack-write/Dockerfile -t mcp-bookstack-write .
