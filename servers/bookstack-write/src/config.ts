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
 * Imágenes en S3 (opcional). Sin bucket, las herramientas de imágenes no se registran.
 * El servidor corre fuera de AWS (sin rol IAM), así que las credenciales son obligatorias en el .env:
 * AWS_ACCESS_KEY_ID y AWS_SECRET_ACCESS_KEY de un usuario IAM limitado al prefijo de Knowledge.
 * La URL pública es la base desde la que se leen las imágenes: el dominio de CloudFront o el del
 * bucket si el prefijo es de lectura pública.
 */
const imagesBucket = (process.env.KNOWLEDGE_IMAGES_BUCKET ?? "").trim();
const awsAccessKeyId = (process.env.AWS_ACCESS_KEY_ID ?? "").trim();
const awsSecretAccessKey = (process.env.AWS_SECRET_ACCESS_KEY ?? "").trim();
if (imagesBucket && (!awsAccessKeyId || !awsSecretAccessKey)) {
  fail("Faltan AWS_ACCESS_KEY_ID y AWS_SECRET_ACCESS_KEY: son obligatorias cuando hay KNOWLEDGE_IMAGES_BUCKET");
}
const imagesPublicUrl = (process.env.KNOWLEDGE_IMAGES_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
if (imagesBucket && !/^https:\/\/[^/?#]+(\/[^?#]*)?$/.test(imagesPublicUrl)) {
  fail("KNOWLEDGE_IMAGES_PUBLIC_URL debe ser una URL https (p. ej. https://dxxxx.cloudfront.net) cuando hay KNOWLEDGE_IMAGES_BUCKET");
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
    bucket: imagesBucket,
    region: (process.env.KNOWLEDGE_IMAGES_REGION || process.env.AWS_REGION || "us-east-1").trim(),
    publicUrl: imagesPublicUrl,
    // Siempre termina en "/" (o vacío = raíz del bucket).
    prefix: imagesPrefix && !imagesPrefix.endsWith("/") ? `${imagesPrefix}/` : imagesPrefix,
    maxBytes: imagesMaxBytes,
    credentials: { accessKeyId: awsAccessKeyId, secretAccessKey: awsSecretAccessKey },
  },
  // Una imagen en base64 ocupa ~4/3 de su tamaño; se deja margen para el resto del JSON-RPC.
  maxBodyBytes: imagesBucket ? Math.max(1_000_000, Math.ceil(imagesMaxBytes * 1.4) + 200_000) : 1_000_000,
} as const;
