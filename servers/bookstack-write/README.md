# mcp-bookstack-write

Servidor MCP de **escritura** para crear y editar el contenido de BookStack guardado en PostgreSQL.
Complementa a [mcp-bookstack](../bookstack), que es de solo lectura: son procesos, roles de base
de datos y tokens independientes. Para buscar y leer se usa aquel; este solo escribe.

Funciona en los mismos dos modos, **stdio** (local) y **http** (remoto), y solo accede a cuatro tablas:
`qs_bookstack_books`, `qs_bookstack_chapters`, `qs_bookstack_pages` y `qs_media_assets` (metadatos de imágenes).

| Herramienta | Qué hace |
|---|---|
| `create_book` / `update_book` | Crea un libro / cambia su nombre, descripción o usuario asignado |
| `create_chapter` / `update_chapter` | Crea un capítulo / cambia su nombre o descripción |
| `create_page` / `update_page` | Crea una página / cambia su título, descripción o contenido |
| `append_to_page` | Agrega contenido al final de una página |
| `upload_image` | Sube una imagen en base64 a Cloudflare R2 y devuelve su URL y la etiqueta `<img>` (opcional, ver [Imágenes](#imágenes)) |
| `request_image_upload` | Devuelve una URL firmada para subir un archivo de imagen con `PUT`, sin pasarlo por el modelo |

No hay herramientas para borrar. Al renombrar, el slug no cambia, para no romper enlaces.

## Protección

1. No hay SQL libre: consultas parametrizadas sobre esas tablas, sin `DELETE`.
2. Rol de base de datos con `SELECT`, `INSERT` y `UPDATE` únicamente sobre esas tablas.
3. Cada operación es una transacción: se aplica completa o no se aplica.
4. El HTML se limpia antes de guardarlo (sin scripts, estilos, iframes ni eventos).
5. Los libros privados y los borradores no se pueden modificar.
6. Las imágenes del bucket se comprueban antes de guardar: deben estar bajo el prefijo de Knowledge y existir.
7. `update_page` no reemplaza una página con imágenes salvo que se pida con `discard_media`.
8. Los errores de la base no se devuelven al cliente y cada cambio queda en el log (`"audit"`).

## Imágenes

Las imágenes van al mismo bucket público de Cloudflare R2 que usa Quiiven_backend, con sus metadatos en
`qs_media_assets` (contrato y puesta en marcha en `docs/imagenes-r2.md` de ese repositorio). Se leen desde
`R2_PUBLIC_URL`, sin firma. Las herramientas devuelven `id` y `public_url`, no la clave del bucket.

Flujo para el agente:

1. `upload_image` (imagen en base64, hasta ~1 MB conviene) o `request_image_upload` (archivo local:
   devuelve la URL firmada y el comando `curl` para subirlo, válido 15 minutos). Con `title`,
   `description` y `tags` la imagen se puede encontrar después con `search_images` del servidor de lectura.
2. Poner el `<img>` devuelto en el `html` de `create_page`, `update_page` o `append_to_page`.
3. Al guardar, el servidor comprueba con `HeadObject` que cada imagen del bucket exista; si una subida
   falló, la página no se guarda. Si todo está bien, las imágenes pasan a `READY` y quedan asociadas a la
   página (`entity_type = bookstack_page`).

Formatos: PNG, JPEG, GIF y WebP, comprobados por su contenido (no por el nombre). SVG no se admite
porque puede llevar scripts. Las imágenes quedan **públicas** para quien tenga la URL; la URL lleva un
UUID, así que no se puede adivinar.

Variables: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT` y
`R2_PUBLIC_URL` (todas o ninguna; el servidor no arranca si falta alguna), `KNOWLEDGE_IMAGES_PREFIX`
(`knowledge/`) y `KNOWLEDGE_IMAGES_MAX_MB` (10). Reemplazan a `KNOWLEDGE_IMAGES_BUCKET`,
`KNOWLEDGE_IMAGES_REGION`, `KNOWLEDGE_IMAGES_PUBLIC_URL` y `AWS_*`. Las páginas que ya enlazan imágenes con la
URL pública anterior no cambian: siguen dependiendo de ese bucket de S3.

## Consideraciones

- **Se escribe en PostgreSQL, no en la API de BookStack.** Si otro proceso sincroniza esas tablas
  desde BookStack, puede sobrescribir los cambios.
- **IDs:** si la columna `id` no tiene valor por defecto, se asigna el mayor existente más uno. Si
  además los IDs vienen de BookStack, un registro nuevo de BookStack puede chocar con uno creado aquí.
- **No hay historial:** reemplazar el contenido de una página no se puede deshacer.

## Base de datos

Crea, como superusuario, un rol `mcp_bookstack_write` con permiso de conexión y `SELECT`, `INSERT`
y `UPDATE` sobre las tres tablas de BookStack. El script no se versiona; pídelo al equipo de Tecnología.
Los permisos sobre `qs_media_assets` los da `sql/media/002_permisos_mcp.sql` de Quiiven_backend.

## Despliegue en un VPS

Corre en el mismo VPS y dominio que el [servidor de lectura](../bookstack), que debe estar levantado:
su Caddy publica este servidor en `/knowledge-write`.

    cd mcp-official/servers/bookstack-write/deploy
    cp .env.example .env
    openssl rand -hex 32          # tokens distintos a los del servidor de lectura
    nano .env                     # DATABASE_URL, MCP_AUTH_TOKENS y, para imágenes, R2_*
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
