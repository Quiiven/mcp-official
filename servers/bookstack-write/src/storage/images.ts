/**
 * Imágenes de las páginas en Cloudflare R2 (API compatible con S3), en el mismo bucket público y con los
 * mismos metadatos (qs_media_assets) que Quiiven_backend. Se leen desde R2_PUBLIC_URL, sin firma. Las URLs
 * firmadas de subida llevan el tamaño y el tipo en la firma.
 *
 * Dos formas de subir:
 *   uploadImage         el cliente manda la imagen en base64 y el servidor la sube (PutObject).
 *   presignImageUpload  el servidor devuelve una URL firmada y el cliente sube el archivo con PUT,
 *                       sin pasar el contenido por el modelo (útil con archivos locales).
 * Antes de guardar una página, verifyImages comprueba que las imágenes del bucket existan; al guardarla,
 * attachToPage (repository.ts) las pasa a READY y las asocia a la página.
 *
 * Las respuestas no incluyen r2_key: el agente solo necesita public_url.
 */
import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "../config.js";
import { transaction } from "../db.js";
import { UserError } from "../errors.js";
import { imageSize } from "./imageSize.js";
import { insertAsset, type VerifiedImage } from "./repository.js";

const { bucket, endpoint, publicUrl, prefix, maxBytes, credentials } = config.images;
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
// WHEN_REQUIRED: sin esto el SDK firma un checksum CRC32 del cuerpo vacío en las URLs firmadas y el
// almacenamiento rechaza el PUT con el archivo real.
const r2 = () =>
  (client ??= new S3Client({
    region: "auto",
    endpoint,
    credentials,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  }));

export const imagesEnabled = () => config.images.enabled;

function requireEnabled() {
  if (!imagesEnabled()) throw new UserError("la carga de imágenes no está configurada (variables R2_*).");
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

const publicUrlFor = (key: string) => `${publicUrl}/${key}`;

type Metadata = { filename: string; alt?: string; title?: string; description?: string; tags?: string[] };

/** Identidad y metadatos semánticos de una imagen nueva. */
function newAsset(input: Metadata, type: ImageType) {
  const id = randomUUID();
  const day = new Date().toISOString().slice(0, 10);
  const key = `${prefix}${day}/${id}/${safeBaseName(input.filename)}.${TYPES[type]}`;
  return {
    id,
    r2_key: key,
    public_url: publicUrlFor(key),
    title: input.title || input.alt?.slice(0, 200) || safeBaseName(input.filename).replace(/-/g, " "),
    description: input.description || null,
    tags: [...new Set((input.tags ?? []).map((t) => t.toLowerCase()))],
    mime_type: type,
  };
}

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
export async function uploadImage(input: Metadata & { dataBase64: string }) {
  requireEnabled();
  const buf = decodeBase64(input.dataBase64);
  if (buf.length === 0) throw new UserError("la imagen está vacía.");
  if (buf.length > maxBytes) throw new UserError(`la imagen supera ${maxMb} MB.`);
  const type = sniffType(buf);
  if (!type) throw new UserError(`formato no admitido; usa ${TYPE_LIST}.`);

  const asset = newAsset(input, type);
  const key = asset.r2_key;
  await r2().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buf,
      ContentType: type,
      // La clave lleva un UUID y nunca se reescribe: se puede cachear sin límite.
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
  const size = imageSize(buf);
  try {
    await transaction((query) =>
      insertAsset(query, {
        ...asset,
        status: "READY",
        width_px: size?.width ?? null,
        height_px: size?.height ?? null,
        size_bytes: buf.length,
      }),
    );
  } catch (err) {
    // Sin metadatos la imagen quedaría huérfana en el bucket.
    await r2().send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => {});
    throw err;
  }
  audit("upload_image", { id: asset.id, key, bytes: buf.length, type });
  return {
    id: asset.id,
    public_url: asset.public_url,
    content_type: type,
    bytes: buf.length,
    html: imgTag(asset.public_url, input.alt),
  };
}

/**
 * URL firmada (PUT) para subir un archivo directamente al bucket. El tamaño y el tipo van en la
 * firma: R2 rechaza la carga si el archivo no mide exactamente `size` o si cambia Content-Type.
 * La imagen queda en PENDING hasta que se guarda una página que la use.
 */
export async function presignImageUpload(input: Metadata & { contentType: string; size: number }) {
  requireEnabled();
  const type = input.contentType.trim().toLowerCase() as ImageType;
  if (!(type in TYPES)) throw new UserError(`content_type no admitido; usa ${TYPE_LIST}.`);
  if (input.size > maxBytes) throw new UserError(`la imagen supera ${maxMb} MB.`);

  const asset = newAsset(input, type);
  const key = asset.r2_key;
  const uploadUrl = await getSignedUrl(
    r2(),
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
  await transaction((query) =>
    insertAsset(query, { ...asset, status: "PENDING", width_px: null, height_px: null, size_bytes: input.size }),
  );
  const headers = { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" };
  audit("presign_image_upload", { id: asset.id, key, bytes: input.size, type });
  return {
    upload_url: uploadUrl,
    method: "PUT",
    headers,
    expires_in_seconds: PRESIGN_TTL_SECONDS,
    id: asset.id,
    public_url: asset.public_url,
    html: imgTag(asset.public_url, input.alt),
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
 * con la URL firmada falló) o enlazar otros objetos del bucket. Devuelve las imágenes comprobadas.
 */
export async function verifyImages(html: string): Promise<VerifiedImage[]> {
  const keys = bucketKeysIn(html);
  if (keys.length === 0) return [];
  if (keys.length > MAX_IMAGES_PER_PAGE) {
    throw new UserError(`la página tiene más de ${MAX_IMAGES_PER_PAGE} imágenes del bucket.`);
  }
  for (const key of keys) {
    if (!key.startsWith(prefix) || key.includes("..") || /%2e|%2f/i.test(key)) {
      throw new UserError(`la imagen "${publicUrlFor(key)}" no es una imagen de Knowledge.`);
    }
  }
  const missing: string[] = [];
  const verified: VerifiedImage[] = [];
  await Promise.all(
    keys.map(async (key) => {
      try {
        const head = await r2().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        const type = String(head.ContentType ?? "").toLowerCase();
        if (type in TYPES) verified.push({ key, type, bytes: Number(head.ContentLength ?? 0) });
        else missing.push(key);
      } catch (err) {
        const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 404 || status === 403) missing.push(key);
        else throw err; // Error de red o de credenciales: se trata como error interno.
      }
    }),
  );
  if (missing.length > 0) {
    throw new UserError(
      `no se encontraron en el bucket estas imágenes (¿falló la subida?): ${missing.map(publicUrlFor).join(", ")}. ` +
        "Súbelas de nuevo con upload_image o request_image_upload y usa la URL que devuelven.",
    );
  }
  return verified;
}
