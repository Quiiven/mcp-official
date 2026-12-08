# mcp-official

Servidores MCP para múltiples propósitos. Monorepo con [npm workspaces](https://docs.npmjs.com/cli/using-npm/workspaces):
cada servidor es un paquete independiente con su propio código, Dockerfile y despliegue.

## Servidores

| Servidor | Paquete | Descripción |
|---|---|---|
| [bookstack](servers/bookstack) | `@quiiven/mcp-bookstack` | Búsqueda de solo lectura en el contenido de BookStack guardado en PostgreSQL (stdio y http). |
| [bookstack-write](servers/bookstack-write) | `@quiiven/mcp-bookstack-write` | Creación y edición de libros, capítulos y páginas de BookStack en PostgreSQL (stdio y http). |
| [github-publish](servers/github-publish) | `@quiiven/mcp-github-publish` | Cambios en repositorios de GitHub con Gitflow: rama de trabajo y pull request hacia `test` (stdio y http). |
| [plugins-read](servers/plugins-read) | `@quiiven/mcp-plugins-read` | Búsqueda y lectura de skills del repositorio de plugins (stdio y http). |
| [plugins-publish](servers/plugins-publish) | `@quiiven/mcp-plugins-publish` | Publicación de skills en el repositorio de plugins, con pull request hacia `draft` (stdio y http). |

## Estructura

```
mcp-official/
├── package.json          workspaces y scripts comunes
├── package-lock.json     lockfile único para todo el repositorio
├── tsconfig.base.json    opciones de TypeScript compartidas
├── servers/              un directorio por servidor MCP
│   ├── bookstack/        lectura
│   │   ├── src/          código fuente
│   │   ├── deploy/       docker-compose y Caddy para el VPS
│   │   ├── Dockerfile
│   │   └── README.md
│   ├── bookstack-write/  escritura (misma estructura)
│   ├── github-publish/   pull requests hacia test (misma estructura)
│   ├── plugins-read/     lectura de skills (misma estructura)
│   └── plugins-publish/  publicación de skills hacia draft (misma estructura)
└── packages/             (futuro) librerías compartidas entre servidores
```

## Uso

Requiere Node 20 o superior (`.nvmrc` indica la versión recomendada). Todo se ejecuta desde la raíz:

    npm install                                   # instala las dependencias de todos los paquetes
    npm run typecheck                             # revisa los tipos de todos los servidores
    npm run bundle                                # genera el bundle de cada servidor
    npm run bundle -w @quiiven/mcp-bookstack      # solo un servidor

Las imágenes Docker se construyen con la raíz como contexto, para usar el lockfile compartido:

    docker build -f servers/bookstack/Dockerfile -t mcp-bookstack .

## Agregar un servidor nuevo

1. Crea `servers/<nombre>/` con:
   - `package.json` con nombre `@quiiven/mcp-<nombre>`, `"private": true` y los scripts
     `build`, `typecheck` y `bundle` (salida en `bundle/mcp-<nombre>.mjs`).
   - `tsconfig.json` que extienda `../../tsconfig.base.json`.
   - `src/index.ts`, `README.md` y, si se despliega, `Dockerfile` y `.env.example`.
2. Ejecuta `npm install` en la raíz para registrarlo en el workspace.
3. Agrégalo a la tabla de servidores de este README.

El código que compartan varios servidores va en `packages/<nombre>/` como paquete
`@quiiven/<nombre>` y se declara como dependencia del servidor que lo use.

## Ramas

- `main`: código estable, lo que está desplegado.
- `develop`: integración del trabajo en curso. Las ramas de trabajo salen de `develop`
  y vuelven a ella por pull request.
