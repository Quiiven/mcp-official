#!/usr/bin/env node
/**
 * Servidor MCP para buscar y usar skills del repositorio de plugins.
 *
 * Capas del código:
 *   config.ts            variables de entorno y ramas
 *   github/client.ts     llamadas a la API de GitHub
 *   github/git.ts        lectura de ramas, árboles y archivos
 *   skills/catalog.ts    búsqueda y lectura de skills
 *   skills/frontmatter.ts  encabezado de SKILL.md
 *   mcp/tools.ts         herramientas MCP (validación y formato de respuesta)
 *   auth.ts              autenticación Bearer del modo http
 *   transports/          stdio (local) y http (remoto, rutas /health y /mcp)
 *   index.ts             arranque: elige el transporte
 *
 * Las variables de entorno están en .env.example.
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
