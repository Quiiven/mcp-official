/**
 * Imágenes de las páginas en un bucket de S3, con el mismo enfoque que lib/ticketUploads.js del
 * backend (Quiiven_backend): cliente S3, claves
 * "<prefijo>AAAA-MM-DD/<uuid>/<nombre>" y URLs firmadas con el tamaño y el tipo incluidos en la firma.
 * El servidor corre fuera de AWS: usa las llaves de acceso del .env (AWS_ACCESS_KEY_ID y
 * AWS_SECRET_ACCESS_KEY), no un rol IAM.
 *
 * A diferencia de los adjuntos de tickets, una imagen de Knowledge se lee indefinidamente, así que
 * no se sirve con una URL firmada (caduca) sino desde KNOWLEDGE_IMAGES_PUBLIC_URL: un CloudFront
 * sobre el bucket o el propio bucket con lectura pública solo para el prefijo de Knowledge.
 *
 * Dos formas de subir:
 *   uploadImage         el cliente manda la imagen en base64 y el servidor la sube (PutObject).
 *   presignImageUpload  el servidor devuelve una URL firmada y el cliente sube el archivo con PUT,
 *                       sin pasar el contenido por el modelo (útil con archivos locales).
 * Antes de guardar una página, verifyImages comprueba que las imágenes del bucket existan.
 */
import { randomUUID } from "node:crypto";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "../config.js";
import { UserError } from "../errors.js";

const { bucket, region, publicUrl, prefix, maxBytes, credentials } = config.images;
const maxMb = Math.round(maxBytes / 1024 / 1024);

/** Formatos permitidos. Sin SVG: puede llevar scripts y se mostraría a otras personas. */
const TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
} as const;
type ImageType = keyof typeof TYPES;
const TYPE_LIST = Object.keys(TYPES).join(", ");

const PRESIGN_TTL_SECONDS = 15 * 60;
const MAX_IMAGES_PER_PAGE = 100;

let client: S3Client | undefined;
// Credenciales explícitas: el SDK no busca otras (perfil ~/.aws, metadatos de EC2), así que se usan
// siempre las llaves del .env. WHEN_REQUIRED: sin esto el SDK firma un checksum CRC32 del cuerpo
// vacío en las URLs firmadas y S3 rechaza el PUT con el archivo real.
const s3 = () =>
  (client ??= new S3Client({ region, credentials, requestChecksumCalculation: "WHEN_REQUIRED" }));

export const imagesEnabled = () => Boolean(bucket);

function requireEnabled() {
  if (!imagesEnabled()) throw new UserError("la carga de imágenes no está configurada (KNOWLEDGE_IMAGES_BUCKET).");
}

/** Tipo real según los primeros bytes; no se confía en el nombre ni en el tipo declarado. */
function sniffType(buf: Buffer): ImageType | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  const head = buf.subarray(0, 12).toString("latin1");
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Nombre seguro para la clave y la URL: sin extensión, solo [a-z0-9-]. */
function safeBaseName(filename: string): string {
  const base = filename
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^.]*$/, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
  return base || "imagen";
}

function newKey(filename: string, type: ImageType): string {
  const day = new Date().toISOString().slice(0, 10);
  return `${prefix}${day}/${randomUUID()}/${safeBaseName(filename)}.${TYPES[type]}`;
}

const publicUrlFor = (key: string) => `${publicUrl}/${key}`;

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const imgTag = (url: string, alt = "") => `<img src="${url}" alt="${escapeAttr(alt)}">`;

function decodeBase64(data: string): Buffer {
  // Se acepta también una data URL ("data:image/png;base64,...").
  const raw = data.replace(/^data:[^;,]*;base64,/i, "").replace(/\s+/g, "");
  if (!raw || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) throw new UserError("data_base64 no es base64 válido.");
  return Buffer.from(raw, raw.includes("-") || raw.includes("_") ? "base64url" : "base64");
}

function audit(action: string, details: Record<string, unknown>) {
  console.error(JSON.stringify({ audit: action, at: new Date().toISOString(), ...details }));
}

/** Sube una imagen recibida en base64 y devuelve su URL pública y la etiqueta <img> para el HTML. */
export async function uploadImage(input: { filename: string; dataBase64: string; alt?: string }) {
  requireEnabled();
  const buf = decodeBase64(input.dataBase64);
  if (buf.length === 0) throw new UserError("la imagen está vacía.");
  if (buf.length > maxBytes) throw new UserError(`la imagen supera ${maxMb} MB.`);
  const type = sniffType(buf);
  if (!type) throw new UserError(`formato no admitido; usa ${TYPE_LIST}.`);

  const key = newKey(input.filename, type);
  await s3().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buf,
      ContentType: type,
      // La clave lleva un UUID y nunca se reescribe: se puede cachear sin límite.
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
  const url = publicUrlFor(key);
  audit("upload_image", { key, bytes: buf.length, type });
  return { url, key, content_type: type, bytes: buf.length, html: imgTag(url, input.alt) };
}

/**
 * URL firmada (PUT) para subir un archivo directamente al bucket. El tamaño y el tipo van en la
 * firma: S3 rechaza la carga si el archivo no mide exactamente `size` o si cambia Content-Type.
 */
export async function presignImageUpload(input: { filename: string; contentType: string; size: number; alt?: string }) {
  requireEnabled();
  const type = input.contentType.trim().toLowerCase() as ImageType;
  if (!(type in TYPES)) throw new UserError(`content_type no admitido; usa ${TYPE_LIST}.`);
  if (input.size > maxBytes) throw new UserError(`la imagen supera ${maxMb} MB.`);

  const key = newKey(input.filename, type);
  const uploadUrl = await getSignedUrl(
    s3(),
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: type,
      ContentLength: input.size,
      CacheControl: "public, max-age=31536000, immutable",
    }),
    {
      expiresIn: PRESIGN_TTL_SECONDS,
      signableHeaders: new Set(["content-length", "content-type", "cache-control"]),
    },
  );
  const url = publicUrlFor(key);
  const headers = { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" };
  audit("presign_image_upload", { key, bytes: input.size, type });
  return {
    upload_url: uploadUrl,
    method: "PUT",
    headers,
    expires_in_seconds: PRESIGN_TTL_SECONDS,
    url,
    key,
    html: imgTag(url, input.alt),
    curl:
      `curl -sS --fail -X PUT -H "Content-Type: ${type}" -H "Cache-Control: ${headers["Cache-Control"]}" ` +
      `--upload-file "RUTA_DEL_ARCHIVO" "${uploadUrl}"`,
  };
}

/** Claves del bucket referenciadas por <img src> en el HTML (solo las de la URL pública configurada). */
function bucketKeysIn(html: string): string[] {
  if (!imagesEnabled()) return [];
  const base = `${publicUrl}/`;
  const keys = new Set<string>();
  for (const m of html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\1/gi)) {
    const src = m[2].replace(/&amp;/g, "&");
    if (!src.startsWith(base)) continue;
    const key = src.slice(base.length).split(/[?#]/)[0];
    keys.add(key);
  }
  return [...keys];
}

/**
 * Antes de guardar una página: cada imagen que apunte al bucket debe estar bajo el prefijo de
 * Knowledge, existir y ser una imagen permitida. Evita publicar imágenes rotas (p. ej. si el PUT
 * con la URL firmada falló) o enlazar otros objetos del bucket.
 */
export async function verifyImages(html: string): Promise<void> {
  const keys = bucketKeysIn(html);
  if (keys.length === 0) return;
  if (keys.length > MAX_IMAGES_PER_PAGE) {
    throw new UserError(`la página tiene más de ${MAX_IMAGES_PER_PAGE} imágenes del bucket.`);
  }
  for (const key of keys) {
    if (!key.startsWith(prefix) || key.includes("..") || /%2e|%2f/i.test(key)) {
      throw new UserError(`la imagen "${key}" no es una imagen de Knowledge.`);
    }
  }
  const missing: string[] = [];
  await Promise.all(
    keys.map(async (key) => {
      try {
        const head = await s3().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        if (!(String(head.ContentType ?? "").toLowerCase() in TYPES)) missing.push(key);
      } catch (err) {
        const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 404 || status === 403) missing.push(key);
        else throw err; // Error de red o de credenciales: se trata como error interno.
      }
    }),
  );
  if (missing.length > 0) {
    throw new UserError(
      `no se encontraron en el bucket estas imágenes (¿falló la subida?): ${missing.join(", ")}. ` +
        "Súbelas de nuevo con upload_image o request_image_upload y usa la URL que devuelven.",
    );
  }
}
