#!/usr/bin/env node
/**
 * Servidor MCP para publicar skills en el repositorio de plugins.
 *
 * Capas del código:
 *   config.ts            variables de entorno y ramas
 *   github/client.ts     llamadas a la API de GitHub
 *   github/git.ts        lectura de ramas, árboles y archivos
 *   github/rules.ts      funciones puras: rutas y contenido que no se publican
 *   skills/layout.ts     ubicación de las skills en el repositorio
 *   skills/publish.ts    publicación: rama de trabajo, commit y pull request hacia draft
 *   skills/validate.ts   funciones puras: formato de SKILL.md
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
