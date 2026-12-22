#!/usr/bin/env node
/**
 * Servidor MCP de solo lectura para buscar contenido de BookStack en PostgreSQL.
 *
 * Capas del código:
 *   config.ts                 variables de entorno
 *   db.ts                     pool y transacción de solo lectura
 *   bookstack/repository.ts   consultas SQL (acceso a datos)
 *   bookstack/service.ts      lógica funcional (búsqueda, índices, paginación, enlaces)
 *   media/repository.ts       consultas SQL de imágenes (solo READY, sin r2_key)
 *   media/service.ts          búsqueda de imágenes por metadatos
 *   text.ts                   utilidades de texto puras (HTML a texto, acentos, fragmentos)
 *   mcp/tools.ts              herramientas MCP (validación y formato de respuesta)
 *   auth.ts                   autenticación Bearer del modo http
 *   transports/stdio.ts       transporte stdio (local)
 *   transports/http.ts        transporte http (remoto, rutas /health y /mcp)
 *   index.ts                  arranque: elige el transporte
 *
 * Dos modos (variable MCP_TRANSPORT):
 *   stdio  (por defecto) se arranca como proceso local.
 *   http   Servidor remoto: escucha en un puerto y exige un token Bearer.
 *
 * Variables de entorno:
 *   DATABASE_URL*            postgres://usuario:clave@host:5432/db
 *   PG_STATEMENT_TIMEOUT_MS=10000  tiempo máximo por consulta.
 *   BOOKSTACK_URL*           URL base de BookStack para devolver enlaces.
 *   MCP_TRANSPORT            "stdio" o "http"
 *   MCP_AUTH_TOKENS*         Uno o varios tokens separados por coma.
 *   PORT=3000                Puerto en modo http.
 *   HOST=0.0.0.0             Interfaz en modo http.
 */
import { config } from "./config.js";
import { startHttp } from "./transports/http.js";
import { startStdio } from "./transports/stdio.js";

if (config.transport === "http") {
  await startHttp();
} else if (config.transport === "stdio") {
  await startStdio();
} else {
  console.error(`MCP_TRANSPORT inválido: "${config.transport}". Usa "stdio" o "http".`);
  process.exit(1);
}