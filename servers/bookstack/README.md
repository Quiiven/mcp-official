# mcp-bookstack

Servidor MCP de solo lectura para buscar contenido de BookStack guardado en PostgreSQL,
escrito en TypeScript. Funciona en dos modos:

- **stdio** (local): Claude Code lo arranca en tu computadora.
- **http** (remoto): corre en un servidor, protegido con token y HTTPS.

Solo accede a tres tablas, `qs_bookstack_books`, `qs_bookstack_chapters` y `qs_bookstack_pages`, y a la vista
`v_media_assets_ready` (metadatos de imágenes).

Herramientas:
- `search_bookstack`: busca palabras en libros, capítulos y páginas (sin distinguir mayúsculas
  ni acentos) y devuelve fragmentos del texto. Se puede limitar a un libro.
- `list_books`: lista los libros, con filtro opcional por nombre.
- `get_book`: índice de un libro (capítulos y páginas, sin contenido).
- `get_chapter`: un capítulo y sus páginas.
- `get_page`: contenido de una página como texto, por partes si es larga.
- `search_images`: busca imágenes por título, descripción, etiquetas o la página o libro al que pertenecen.
- `get_image`: una imagen por su ID.

Las herramientas de imágenes devuelven solo `id`, `public_url`, `title`, `description`, `tags`, `entity_type`,
`entity_id` y `extra_metadata`. No abren la imagen ni muestran su clave en R2 ni URLs firmadas.

Las páginas en borrador y los libros privados no se muestran, tampoco sus imágenes. Las imágenes incrustadas
en base64 se descartan.

Protección (en capas):
1. No hay SQL libre: el cliente no puede escribir consultas, solo usar las herramientas,
   que ejecutan consultas fijas y parametrizadas.
2. No se expone la estructura de la base: no hay herramientas de tablas o columnas, las
   respuestas usan nombres de campo propios y los errores de la base no se devuelven
   al cliente (solo se registran en el log del servidor).
3. Rol de base de datos con `SELECT` únicamente sobre las tres tablas y la vista de imágenes.
4. Cada consulta corre en una transacción `READ ONLY` que siempre se revierte, con timeout.

Variable opcional `BOOKSTACK_URL` (por ejemplo `https://docs.tudominio.com`): si se define,
los resultados incluyen el enlace a cada libro, capítulo y página.

---

## Despliegue remoto en un VPS (Docker + Caddy)

Requisitos del servidor: Linux con Docker, **1 vCPU y 1 GB de RAM** son suficientes
(el servidor usa unos 70 MB). Un dominio o subdominio que apunte a la IP del servidor.

### 1. DNS

Crea un registro **A** (IPv4) y, si tu servidor tiene IPv6, un **AAAA**:
`mcp.tudominio.com → IP del servidor`.

### 2. Firewall

Abre solo los puertos **80** y **443** (Caddy los usa para HTTPS y para obtener el certificado).
No abras el 3000: el MCP solo es accesible a través de Caddy.

    sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable

### 3. Instalar Docker

    curl -fsSL https://get.docker.com | sudo sh

### 4. Rol de solo lectura en tu base

Crea, como superusuario, un rol `mcp_readonly` con permiso de conexión y `SELECT` únicamente
sobre las tres tablas que usa el servidor, sin acceso a ninguna otra. El script para hacerlo no
se versiona en este repositorio; pídelo al equipo de Tecnología.

La vista de imágenes y su permiso los crea `sql/media` de Quiiven_backend. Si la vista no existe, el servidor
lee `qs_media_assets` filtrando `status = 'READY'`, y entonces el rol necesita `SELECT` sobre esa tabla.

### 5. Configurar

    git clone git@github.com:Quiiven/mcp-official.git && cd mcp-official/servers/bookstack/deploy
    cp .env.example .env
    openssl rand -hex 32          # genera un token; repite para cada persona
    nano .env                     # MCP_DOMAIN, DATABASE_URL y MCP_AUTH_TOKENS

**Si Postgres corre en el mismo servidor (fuera de Docker):**
- En `.env` usa `DATABASE_URL=postgres://mcp_readonly:CLAVE@host.docker.internal:5432/mi_base`
- Agrega al servicio `mcp-bookstack` en `docker-compose.yml`:

      extra_hosts:
        - "host.docker.internal:host-gateway"

- En `postgresql.conf`: `listen_addresses = 'localhost,172.17.0.1'`
- En `pg_hba.conf`: `host  mi_base  mcp_readonly  172.16.0.0/12  scram-sha-256`
- Reinicia Postgres. No abras el puerto 5432 en el firewall.

### 6. Levantar

    docker compose up -d --build
    docker compose logs -f

Comprueba:

    curl https://mcp.tudominio.com/health        # {"status":"ok"}

### 7. Conectar desde Claude Code

    claude mcp add --transport http postgres https://mcp.tudominio.com/knowledge-read \
      --header "Authorization: Bearer TU_TOKEN"

Para compartirlo en un proyecto sin subir el token, en `.mcp.json`:

    {
      "mcpServers": {
        "postgres": {
          "type": "http",
          "url": "https://mcp.tudominio.com/knowledge-read",
          "headers": { "Authorization": "Bearer ${POSTGRES_MCP_TOKEN}" }
        }
      }
    }

Cada persona define `POSTGRES_MCP_TOKEN` en su entorno con su propio token.

### Mantenimiento

- **Revocar acceso:** quita el token de `MCP_AUTH_TOKENS` en `.env` y ejecuta `docker compose up -d`.
- **Actualizar el código:** `git pull && docker compose up -d --build`.
- **Ver logs:** `docker compose logs -f mcp-bookstack`.

---

## Modo local (stdio)

    npm install                   # desde la raíz del repositorio
    npm run bundle -w @quiiven/mcp-bookstack
    claude mcp add postgres --scope local \
      --env DATABASE_URL=postgres://mcp_readonly:CLAVE@localhost:5432/mi_base \
      -- node /ruta/mcp-official/servers/bookstack/bundle/mcp-bookstack.mjs

## Desarrollo

Los comandos se ejecutan desde la raíz del repositorio (`-w` elige el paquete):

    npm install
    npm run typecheck -w @quiiven/mcp-bookstack
    npm run build -w @quiiven/mcp-bookstack     # compila a servers/bookstack/dist/
    npm run bundle -w @quiiven/mcp-bookstack    # genera servers/bookstack/bundle/mcp-bookstack.mjs
    MCP_TRANSPORT=http MCP_AUTH_TOKENS=$(openssl rand -hex 32) DATABASE_URL=...       node servers/bookstack/bundle/mcp-bookstack.mjs

Imagen Docker (el contexto es la raíz del repositorio):

    docker build -f servers/bookstack/Dockerfile -t mcp-bookstack .
