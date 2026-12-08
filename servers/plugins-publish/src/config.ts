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

const githubToken = (process.env.GITHUB_TOKEN ?? "").trim();
if (!githubToken) fail("Falta la variable de entorno GITHUB_TOKEN");

const repo = (process.env.GITHUB_REPO ?? "").trim();
if (!/^[A-Za-z0-9-]+\/(?!\.{1,2}$)[\w.-]+$/.test(repo)) fail("Falta GITHUB_REPO o no tiene la forma organización/repositorio");

/** Rama de integración: de ella nacen las ramas de trabajo y a ella apuntan los pull requests. No es configurable. */
export const DRAFT_BRANCH = "draft";

export const config = {
  githubToken,
  repo,
  githubApiUrl: (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, ""),
  githubTimeoutMs: intEnv("GITHUB_TIMEOUT_MS", 20_000, 1),
  transport: (process.env.MCP_TRANSPORT ?? "stdio").toLowerCase(),
  port: intEnv("PORT", 3000, 1, 65_535),
  host: process.env.HOST ?? "0.0.0.0",
  authTokens: process.env.MCP_AUTH_TOKENS ?? "",
  maxBodyBytes: 5_000_000,
} as const;
