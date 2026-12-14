#!/usr/bin/env node
/**
 * Servidor MCP de escritura para crear y editar contenido de BookStack en PostgreSQL.
 *
 * Capas del código:
 *   config.ts                 variables de entorno
 *   db.ts                     pool y transacciones de escritura
 *   bookstack/repository.ts   consultas SQL (acceso a datos)
 *   bookstack/service.ts      lógica funcional (validaciones, slugs, enlaces)
 *   content.ts                funciones puras: limpieza de HTML y slugs
 *   storage/images.ts         imágenes en S3 (subida, URL firmada y verificación)
 *   errors.ts                 UserError (mensaje que sí se muestra al cliente)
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
 *   KNOWLEDGE_IMAGES_BUCKET  Bucket de S3 para imágenes (opcional; sin él no hay herramientas de imágenes).
 *   KNOWLEDGE_IMAGES_PUBLIC_URL*  URL https pública de las imágenes (CloudFront o bucket).
 *   KNOWLEDGE_IMAGES_REGION, KNOWLEDGE_IMAGES_PREFIX=knowledge/, KNOWLEDGE_IMAGES_MAX_MB=10
 *   AWS_ACCESS_KEY_ID*, AWS_SECRET_ACCESS_KEY*  Llaves de acceso a S3 (obligatorias si hay bucket).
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
