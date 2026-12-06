/**
 * Transporte HTTP (servidor remoto).
 *
 * Rutas:
 *   GET  /health  sin autenticación, solo indica si la BD responde.
 *   POST /mcp     MCP sin estado, exige token Bearer.
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createBearerAuth, type Authenticator } from "../auth.js";
import { config } from "../config.js";
import { pool } from "../db.js";
import { buildMcpServer } from "../mcp/tools.js";

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function jsonRpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) {
  sendJson(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > config.maxBodyBytes) throw new Error("BODY_TOO_LARGE");
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

function requestPath(req: IncomingMessage): string | null {
  try {
    return new URL(req.url ?? "/", "http://localhost").pathname;
  } catch {
    return null;
  }
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, isAuthorized: Authenticator) {
  const pathname = requestPath(req);
  if (pathname === null) {
    return sendJson(res, 400, { error: "bad_request" });
  }

  if (pathname === "/health" && req.method === "GET") {
    try {
      await pool.query("SELECT 1");
      return sendJson(res, 200, { status: "ok" });
    } catch {
      return sendJson(res, 503, { status: "db_unavailable" });
    }
  }

  if (pathname !== "/mcp") {
    return sendJson(res, 404, { error: "not_found" });
  }

  if (!isAuthorized(req)) {
    return jsonRpcError(res, 401, "No autorizado", { "WWW-Authenticate": 'Bearer realm="mcp-bookstack-write"' });
  }

  if (req.method !== "POST") {
    return jsonRpcError(res, 405, "Método no permitido", { Allow: "POST" });
  }

  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const tooLarge = err instanceof Error && err.message === "BODY_TOO_LARGE";
    return jsonRpcError(res, tooLarge ? 413 : 400, tooLarge ? "Cuerpo demasiado grande" : "JSON inválido");
  }

  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    console.error("Error procesando petición MCP:", err);
    if (!res.headersSent) jsonRpcError(res, 500, "Error interno");
  }
}

export async function startHttp() {
  let isAuthorized: Authenticator;
  try {
    isAuthorized = createBearerAuth(config.authTokens);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }

  const httpServer = createHttpServer((req, res) => {
    handleRequest(req, res, isAuthorized).catch((err) => {
      console.error("Error no controlado en la petición HTTP:", err);
      if (!res.headersSent) jsonRpcError(res, 500, "Error interno");
      else res.destroy();
    });
  });

  httpServer.listen(config.port, config.host, () => {
    console.error(`bookstack-write-mcp (http) escuchando en http://${config.host}:${config.port}/mcp`);
  });

  const shutdown = () => {
    httpServer.close();
    pool.end().catch(() => {});
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
