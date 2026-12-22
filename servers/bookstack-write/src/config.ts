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

/**
 * Imágenes en Cloudflare R2 (opcional), en el mismo bucket público que usa Quiiven_backend. Sin ninguna
 * variable R2_* las herramientas de imágenes no se registran; si se define una, son obligatorias todas.
 */
const R2_VARS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET_NAME",
  "R2_ENDPOINT",
  "R2_PUBLIC_URL",
] as const;
const r2 = Object.fromEntries(R2_VARS.map((name) => [name, (process.env[name] ?? "").trim()])) as Record<
  (typeof R2_VARS)[number],
  string
>;
const imagesEnabled = R2_VARS.some((name) => r2[name]);
if (imagesEnabled) {
  const missing = R2_VARS.filter((name) => !r2[name]);
  if (missing.length > 0) fail(`Faltan variables de entorno de Cloudflare R2: ${missing.join(", ")}`);
  if (!/^https:\/\/[^/?#]+\/?$/.test(r2.R2_ENDPOINT)) {
    fail("R2_ENDPOINT debe ser https://<ACCOUNT_ID>.r2.cloudflarestorage.com, sin el nombre del bucket");
  }
  if (!r2.R2_ENDPOINT.toLowerCase().startsWith(`https://${r2.R2_ACCOUNT_ID.toLowerCase()}.`)) {
    fail("R2_ENDPOINT no corresponde a R2_ACCOUNT_ID");
  }
  if (!/^https:\/\/[^/?#]+(\/[^?#]*)?$/.test(r2.R2_PUBLIC_URL)) fail("R2_PUBLIC_URL debe ser una URL https");
} else if ((process.env.KNOWLEDGE_IMAGES_BUCKET ?? "").trim()) {
  fail("KNOWLEDGE_IMAGES_BUCKET (S3) ya no se usa: define las variables R2_* de Cloudflare R2");
}
const imagesPrefix = (process.env.KNOWLEDGE_IMAGES_PREFIX ?? "knowledge/").trim().replace(/^\/+/, "");
if (imagesPrefix.includes("..")) fail("KNOWLEDGE_IMAGES_PREFIX inválido");
const imagesMaxBytes = intEnv("KNOWLEDGE_IMAGES_MAX_MB", 10, 1, 50) * 1024 * 1024;

export const config = {
  databaseUrl,
  statementTimeoutMs: intEnv("PG_STATEMENT_TIMEOUT_MS", 10_000, 1),
  bookstackUrl: (process.env.BOOKSTACK_URL ?? "").trim().replace(/\/+$/, ""),
  transport: (process.env.MCP_TRANSPORT ?? "stdio").toLowerCase(),
  port: intEnv("PORT", 3000, 1, 65_535),
  host: process.env.HOST ?? "0.0.0.0",
  authTokens: process.env.MCP_AUTH_TOKENS ?? "",
  images: {
    enabled: imagesEnabled,
    bucket: r2.R2_BUCKET_NAME,
    endpoint: r2.R2_ENDPOINT,
    publicUrl: r2.R2_PUBLIC_URL.replace(/\/+$/, ""),
    // Siempre termina en "/" (o vacío = raíz del bucket).
    prefix: imagesPrefix && !imagesPrefix.endsWith("/") ? `${imagesPrefix}/` : imagesPrefix,
    maxBytes: imagesMaxBytes,
    credentials: { accessKeyId: r2.R2_ACCESS_KEY_ID, secretAccessKey: r2.R2_SECRET_ACCESS_KEY },
  },
  // Una imagen en base64 ocupa ~4/3 de su tamaño; se deja margen para el resto del JSON-RPC.
  maxBodyBytes: imagesEnabled ? Math.max(1_000_000, Math.ceil(imagesMaxBytes * 1.4) + 200_000) : 1_000_000,
} as const;
