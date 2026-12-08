/** Transporte stdio (local): Claude Code arranca el servidor como proceso hijo. */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildMcpServer } from "../mcp/tools.js";

export async function startStdio() {
  const shutdown = () => process.exit(0);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const server = buildMcpServer();
  await server.connect(new StdioServerTransport());
  console.error(`plugins-publish-mcp (stdio) listo.`);
}
