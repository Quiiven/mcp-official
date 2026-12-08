#!/usr/bin/env node
/**
 * Servidor MCP para publicar cambios en GitHub con Gitflow: rama de trabajo y pull request hacia test.
 *
 * Capas del código:
 *   config.ts            variables de entorno y rama de integración
 *   github/client.ts     llamadas a la API de GitHub
 *   github/service.ts    lógica funcional (ramas, commits y pull requests)
 *   github/rules.ts      funciones puras: rutas y contenido que no se publican
 *   mcp/tools.ts         herramientas MCP (validación y formato de respuesta)
 *   auth.ts              autenticación Bearer del modo http
 *   transports/stdio.ts  transporte stdio (local)
 *   transports/http.ts   transporte http (remoto, rutas /health y /mcp)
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
