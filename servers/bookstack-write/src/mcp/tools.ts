/**
 * Capa MCP: registra las herramientas, valida la entrada con zod y traduce el resultado
 * (o el error) de la capa de servicio al formato de respuesta MCP.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  UserError,
  appendToPage,
  createBook,
  createChapter,
  createPage,
  updateBook,
  updateChapter,
  updatePage,
} from "../bookstack/service.js";
import { config } from "../config.js";
import { imagesEnabled, presignImageUpload, uploadImage } from "../storage/images.js";

function asText(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function asUserError(message: string) {
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

/** Los errores internos (p. ej. de la BD) pueden mencionar tablas o columnas: se registran y no se devuelven. */
function asInternalError(err: unknown) {
  console.error("Error interno al ejecutar una herramienta:", err);
  return asUserError("no se pudo confirmar el cambio en BookStack. Comprueba si se aplicó antes de reintentar.");
}

/** Ejecuta la lógica de una herramienta y convierte su resultado en una respuesta MCP. */
async function respond(action: () => Promise<unknown>) {
  try {
    return asText(await action());
  } catch (err) {
    return err instanceof UserError ? asUserError(err.message) : asInternalError(err);
  }
}

// PostgreSQL no admite el carácter nulo en columnas de texto.
const text = (max: number) =>
  z.string().max(max).refine((s) => !s.includes("\0"), "No se permite el carácter nulo");

const idSchema = z.number().int().positive();
const nameSchema = text(255).trim().min(1);
const assignedToSchema = text(255).trim();
const descriptionSchema = text(1000).trim();
const htmlSchema = text(500_000)
  .min(1)
  .describe(
    "Contenido en HTML, no Markdown: h2-h6, p, ul/ol/li, table, pre/code, blockquote, a, img con URL http(s). " +
      "Se eliminan scripts, estilos, iframes e imágenes base64." +
      (imagesEnabled()
        ? " Para incluir una imagen, súbela primero con upload_image o request_image_upload y usa el <img> que devuelven."
        : ""),
  );

const CREATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const OVERWRITES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "bookstack-write-mcp", version: "0.1.0" });

  server.registerTool(
    "create_book",
    {
      title: "Crear libro",
      description: "Crea un libro público en BookStack. Comprueba antes que no exista uno igual.",
      inputSchema: {
        name: nameSchema.describe("Nombre del libro"),
        description: descriptionSchema.optional().describe("Descripción en texto plano"),
        assigned_to: assignedToSchema.optional().describe("Usuario asignado al libro"),
      },
      annotations: CREATES,
    },
    ({ assigned_to, ...input }) => respond(() => createBook({ ...input, assignedTo: assigned_to })),
  );

  server.registerTool(
    "update_book",
    {
      title: "Editar libro",
      description: "Cambia el nombre, la descripción o el usuario asignado de un libro. Lo que no se indica queda igual.",
      inputSchema: {
        book_id: idSchema.describe("ID del libro"),
        name: nameSchema.optional().describe("Nombre nuevo"),
        description: descriptionSchema.optional().describe("Descripción nueva en texto plano"),
        assigned_to: assignedToSchema.optional().describe("Usuario asignado; vacío quita la asignación"),
      },
      annotations: OVERWRITES,
    },
    ({ book_id, assigned_to, ...input }) =>
      respond(() => updateBook({ bookId: book_id, assignedTo: assigned_to, ...input })),
  );

  server.registerTool(
    "create_chapter",
    {
      title: "Crear capítulo",
      description: "Crea un capítulo al final de un libro.",
      inputSchema: {
        book_id: idSchema.describe("ID del libro"),
        name: nameSchema.describe("Nombre del capítulo"),
        description: descriptionSchema.optional().describe("Descripción en texto plano"),
      },
      annotations: CREATES,
    },
    ({ book_id, ...input }) => respond(() => createChapter({ bookId: book_id, ...input })),
  );

  server.registerTool(
    "update_chapter",
    {
      title: "Editar capítulo",
      description: "Cambia el nombre o la descripción de un capítulo. Lo que no se indica queda igual.",
      inputSchema: {
        chapter_id: idSchema.describe("ID del capítulo"),
        name: nameSchema.optional().describe("Nombre nuevo"),
        description: descriptionSchema.optional().describe("Descripción nueva en texto plano"),
      },
      annotations: OVERWRITES,
    },
    ({ chapter_id, ...input }) => respond(() => updateChapter({ chapterId: chapter_id, ...input })),
  );

  server.registerTool(
    "create_page",
    {
      title: "Crear página",
      description:
        "Crea y publica una página al final de un capítulo (chapter_id) o suelta en un libro (book_id). Indica solo uno de los dos.",
      inputSchema: {
        book_id: idSchema.optional().describe("ID del libro, para una página sin capítulo"),
        chapter_id: idSchema.optional().describe("ID del capítulo"),
        name: nameSchema.describe("Título de la página"),
        description: descriptionSchema.optional().describe("Descripción en texto plano"),
        html: htmlSchema,
      },
      annotations: CREATES,
    },
    ({ book_id, chapter_id, ...input }) => respond(() => createPage({ bookId: book_id, chapterId: chapter_id, ...input })),
  );

  server.registerTool(
    "update_page",
    {
      title: "Editar página",
      description:
        "Cambia el título, la descripción o el contenido de una página. Lo que no se indica queda igual. " +
        "html REEMPLAZA todo el contenido y no se puede deshacer: lee antes la página completa. " +
        "Para agregar al final usa append_to_page.",
      inputSchema: {
        page_id: idSchema.describe("ID de la página"),
        name: nameSchema.optional().describe("Título nuevo"),
        description: descriptionSchema.optional().describe("Descripción nueva en texto plano"),
        html: htmlSchema.optional(),
        discard_media: z
          .boolean()
          .optional()
          .describe("Permite reemplazar una página con imágenes, que se pierden. Solo si el usuario lo confirmó."),
      },
      annotations: OVERWRITES,
    },
    ({ page_id, discard_media, ...input }) =>
      respond(() => updatePage({ pageId: page_id, discardMedia: discard_media, ...input })),
  );

  server.registerTool(
    "append_to_page",
    {
      title: "Agregar a una página",
      description: "Agrega contenido al final de una página sin modificar lo que ya tiene.",
      inputSchema: { page_id: idSchema.describe("ID de la página"), html: htmlSchema },
      annotations: CREATES,
    },
    ({ page_id, html }) => respond(() => appendToPage({ pageId: page_id, html })),
  );

  if (imagesEnabled()) registerImageTools(server);

  return server;
}

/** Solo se registran si hay bucket configurado (variables R2_*). */
function registerImageTools(server: McpServer) {
  const maxMb = Math.round(config.images.maxBytes / 1024 / 1024);
  const filenameSchema = text(255).trim().min(1).describe("Nombre del archivo, p. ej. diagrama-flujo.png");
  // Permiten encontrar la imagen después con search_images del servidor de lectura.
  const metadataSchema = {
    alt: text(500).trim().optional().describe("Texto alternativo: qué muestra la imagen"),
    title: text(200).trim().optional().describe("Título de la imagen (por defecto, alt o el nombre del archivo)"),
    description: text(2000).trim().optional().describe("Descripción de la imagen, para encontrarla al buscar"),
    tags: z.array(text(50).trim().min(1)).max(20).optional().describe("Etiquetas para clasificar la imagen"),
  };

  server.registerTool(
    "upload_image",
    {
      title: "Subir imagen",
      description:
        `Sube una imagen (PNG, JPEG, GIF o WebP, hasta ${maxMb} MB) al almacenamiento de Knowledge y devuelve su URL ` +
        "y la etiqueta <img> lista para poner en el html de create_page, update_page o append_to_page. " +
        "La imagen queda visible para cualquiera que tenga la URL: no subas información confidencial. " +
        "Si la imagen es un archivo local o pesa más de 1 MB, usa request_image_upload.",
      inputSchema: {
        filename: filenameSchema,
        data_base64: z
          .string()
          .min(1)
          .max(Math.ceil(config.images.maxBytes * 1.37) + 100)
          .describe("Contenido de la imagen en base64 (se acepta también una data URL)"),
        ...metadataSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ data_base64, ...input }) => respond(() => uploadImage({ ...input, dataBase64: data_base64 })),
  );

  server.registerTool(
    "request_image_upload",
    {
      title: "Pedir URL para subir una imagen",
      description:
        "Devuelve una URL firmada (válida 15 minutos) para subir un archivo de imagen con PUT, sin enviar su contenido " +
        "por aquí; útil para archivos locales. Sube el archivo con el comando curl de la respuesta (mismos encabezados " +
        "y exactamente el tamaño indicado) y después usa la etiqueta <img> devuelta en el html de la página. " +
        "Al guardar la página se comprueba que la imagen se haya subido. " +
        "La imagen queda visible para cualquiera que tenga la URL: no subas información confidencial.",
      inputSchema: {
        filename: filenameSchema,
        content_type: z
          .enum(["image/png", "image/jpeg", "image/gif", "image/webp"])
          .describe("Tipo del archivo"),
        size: z
          .number()
          .int()
          .positive()
          .max(config.images.maxBytes)
          .describe(`Tamaño exacto del archivo en bytes (máximo ${maxMb} MB)`),
        ...metadataSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ content_type, ...input }) => respond(() => presignImageUpload({ ...input, contentType: content_type })),
  );
}
