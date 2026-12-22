/**
 * Capa MCP: registra las herramientas, valida la entrada con zod y traduce el resultado
 * (o el error) de la capa de servicio al formato de respuesta MCP.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { UserError, getBookIndex, getChapter, listBooks, readPage, searchBookstack } from "../bookstack/service.js";
import { getImage, searchImages } from "../media/service.js";

function asText(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function asUserError(message: string) {
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

/** Los errores internos (p. ej. de la BD) pueden mencionar tablas o columnas: se registran y no se devuelven. */
function asInternalError(err: unknown) {
  console.error("Error interno al ejecutar una herramienta:", err);
  return asUserError("no se pudo consultar BookStack. Intenta de nuevo más tarde.");
}

/** Ejecuta la lógica de una herramienta y convierte su resultado en una respuesta MCP. */
async function respond(action: () => Promise<unknown>) {
  try {
    return asText(await action());
  } catch (err) {
    return err instanceof UserError ? asUserError(err.message) : asInternalError(err);
  }
}

const idSchema = z.number().int().positive();

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "bookstack-mcp", version: "0.4.0" });

  server.registerTool(
    "search_bookstack",
    {
      title: "Buscar en BookStack",
      description:
        "Busca en la documentación de BookStack (libros, capítulos y páginas) por palabras clave. " +
        "Todas las palabras deben aparecer; no distingue mayúsculas ni acentos. " +
        "Devuelve coincidencias con un fragmento del texto. Usa get_page para leer una página completa.",
      inputSchema: {
        query: z.string().min(2).max(200).describe("Palabras a buscar"),
        book_id: idSchema.optional().describe("Limitar la búsqueda a un libro"),
        limit: z.number().int().min(1).max(25).optional().describe("Máximo de páginas a devolver (por defecto 10)"),
      },
      annotations: { readOnlyHint: true },
    },
    ({ query, book_id, limit }) => respond(() => searchBookstack({ query, bookId: book_id, limit })),
  );

  server.registerTool(
    "list_books",
    {
      title: "Listar libros",
      description: "Lista los libros de BookStack con su descripción y número de capítulos y páginas.",
      inputSchema: {
        name_contains: z.string().max(100).optional().describe("Filtrar por texto en el nombre"),
        limit: z.number().int().min(1).max(200).optional().describe("Máximo de libros (por defecto 100)"),
        offset: z.number().int().min(0).optional().describe("Desplazamiento para paginar"),
      },
      annotations: { readOnlyHint: true },
    },
    ({ name_contains, limit, offset }) => respond(() => listBooks({ nameContains: name_contains, limit, offset })),
  );

  server.registerTool(
    "get_book",
    {
      title: "Índice de un libro",
      description: "Devuelve un libro con su índice: capítulos en orden y las páginas de cada uno (sin el contenido).",
      inputSchema: { book_id: idSchema.describe("ID del libro") },
      annotations: { readOnlyHint: true },
    },
    ({ book_id }) => respond(() => getBookIndex(book_id)),
  );

  server.registerTool(
    "get_chapter",
    {
      title: "Capítulo",
      description: "Devuelve un capítulo con su descripción y la lista de sus páginas (sin el contenido).",
      inputSchema: { chapter_id: idSchema.describe("ID del capítulo") },
      annotations: { readOnlyHint: true },
    },
    ({ chapter_id }) => respond(() => getChapter(chapter_id)),
  );

  server.registerTool(
    "get_page",
    {
      title: "Leer página",
      description:
        "Devuelve el contenido de una página de BookStack como texto. " +
        "Las páginas largas se entregan por partes: usa next_offset para continuar.",
      inputSchema: {
        page_id: idSchema.describe("ID de la página"),
        offset: z.number().int().min(0).optional().describe("Carácter desde el que leer (por defecto 0)"),
        max_chars: z
          .number()
          .int()
          .min(1000)
          .max(100_000)
          .optional()
          .describe("Máximo de caracteres a devolver (por defecto 20000)"),
      },
      annotations: { readOnlyHint: true },
    },
    ({ page_id, offset, max_chars }) => respond(() => readPage({ pageId: page_id, offset, maxChars: max_chars })),
  );

  server.registerTool(
    "search_images",
    {
      title: "Buscar imágenes",
      description:
        "Busca imágenes por sus metadatos (título, descripción y etiquetas), sin abrirlas. Todas las palabras deben " +
        "aparecer; no distingue mayúsculas ni acentos. Sin filtros devuelve las más recientes. " +
        "public_url es la dirección para mostrar o enlazar la imagen.",
      inputSchema: {
        query: z.string().min(2).max(200).optional().describe("Palabras a buscar"),
        tags: z.array(z.string().trim().min(1).max(50)).max(20).optional().describe("Etiquetas que debe tener (todas)"),
        entity_type: z
          .enum(["bookstack_page", "bookstack_book"])
          .optional()
          .describe("Tipo de contenido al que pertenece la imagen"),
        entity_id: z.string().trim().min(1).max(100).optional().describe("ID de esa página o libro (requiere entity_type)"),
        limit: z.number().int().min(1).max(50).optional().describe("Máximo de imágenes (por defecto 20)"),
        offset: z.number().int().min(0).optional().describe("Desplazamiento para paginar"),
      },
      annotations: { readOnlyHint: true },
    },
    ({ entity_type, entity_id, ...input }) =>
      respond(() => searchImages({ ...input, entityType: entity_type, entityId: entity_id })),
  );

  server.registerTool(
    "get_image",
    {
      title: "Imagen",
      description: "Devuelve los metadatos y la dirección pública de una imagen.",
      inputSchema: { image_id: z.uuid().describe("ID de la imagen") },
      annotations: { readOnlyHint: true },
    },
    ({ image_id }) => respond(() => getImage(image_id)),
  );

  return server;
}
