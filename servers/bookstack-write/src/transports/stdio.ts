/** Transporte stdio (local): Claude Code arranca el servidor como proceso hijo. */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { pool } from "../db.js";
import { buildMcpServer } from "../mcp/tools.js";

export async function startStdio() {
  const shutdown = () => pool.end().finally(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const server = buildMcpServer();
  await server.connect(new StdioServerTransport());
  console.error(`bookstack-write-mcp (stdio) listo.`);
}
