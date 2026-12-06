/** Configuración leída de variables de entorno (se valida al arrancar). */

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function intEnv(name: string, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) fail(`Valor inválido para ${name}: "${raw}"`);
  return n;
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) fail("Falta la variable de entorno DATABASE_URL");

export const config = {
  databaseUrl,
  statementTimeoutMs: intEnv("PG_STATEMENT_TIMEOUT_MS", 10_000, 1),
  bookstackUrl: (process.env.BOOKSTACK_URL ?? "").trim().replace(/\/+$/, ""),
  transport: (process.env.MCP_TRANSPORT ?? "stdio").toLowerCase(),
  port: intEnv("PORT", 3000, 1, 65_535),
  host: process.env.HOST ?? "0.0.0.0",
  authTokens: process.env.MCP_AUTH_TOKENS ?? "",
  maxBodyBytes: 1_000_000,
} as const;
