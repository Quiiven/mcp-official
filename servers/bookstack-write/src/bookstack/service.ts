/**
 * Lógica funcional de escritura en BookStack: validaciones, slugs, orden y enlaces.
 * No contiene SQL ni conoce el protocolo MCP. Cada operación es una transacción.
 */
import { config } from "../config.js";
import { cleanHtml, hasContent, slugify, uniqueSlug } from "../content.js";
import { transaction, type Query } from "../db.js";
import { UserError } from "../errors.js";
import { verifyImages } from "../storage/images.js";
import { attachToPage } from "../storage/repository.js";
import * as repo from "./repository.js";

export { UserError };

function url(bookSlug: string | null, kind?: "chapter" | "page", slug?: string | null) {
  if (!config.bookstackUrl || !bookSlug || (kind && !slug)) return undefined;
  const base = `${config.bookstackUrl}/books/${bookSlug}`;
  return kind ? `${base}/${kind}/${slug}` : base;
}

/** Registro de auditoría en el log del servidor (sin el contenido). */
function audit(action: string, details: Record<string, unknown>) {
  console.error(JSON.stringify({ audit: action, at: new Date().toISOString(), ...details }));
}

async function requireBook(query: Query, id: number) {
  const book = await repo.findBook(query, id);
  if (!book) throw new UserError(`no existe el libro ${id}.`);
  return book;
}

async function requireChapter(query: Query, id: number) {
  const chapter = await repo.findChapter(query, id);
  if (!chapter) throw new UserError(`no existe el capítulo ${id}.`);
  return chapter;
}

async function requirePage(query: Query, id: number) {
  const page = await repo.findPage(query, id);
  if (!page) throw new UserError(`no existe la página ${id}.`);
  return page;
}

/** Limpia el HTML y comprueba que las imágenes del bucket existan. Va fuera de la transacción (llama a R2). */
async function requireHtml(raw: string) {
  const html = cleanHtml(raw);
  if (!hasContent(html)) throw new UserError("el contenido está vacío o solo tiene HTML no permitido.");
  return { html, images: await verifyImages(html) };
}

/** Campos presentes en la petición; falla si no hay ninguno que cambiar. */
function definedFields(fields: Record<string, unknown>) {
  const changes = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  if (Object.keys(changes).length === 0) throw new UserError("no se indicó ningún cambio.");
  return changes;
}

// ---------------------------------------------------------------------------
// Libros
// ---------------------------------------------------------------------------

export async function createBook(input: { name: string; description?: string; assignedTo?: string }) {
  const result = await transaction(async (query) => {
    await repo.lockForInsert(query, "book");
    const slug = uniqueSlug(slugify(input.name), await repo.findSlugs(query, "book"));
    const id = await repo.insert(query, "book", {
      name: input.name,
      slug,
      description: input.description ?? "",
      is_private: false,
      assigned_to: input.assignedTo || null,
      chapter_count: 0,
      page_count: 0,
    });
    return { book_id: id, name: input.name, url: url(slug) };
  });
  audit("create_book", { book_id: result.book_id });
  return result;
}

/** El slug no cambia al renombrar, para no romper los enlaces existentes (igual en capítulos y páginas). */
export async function updateBook(input: { bookId: number; name?: string; description?: string; assignedTo?: string }) {
  const changes = definedFields({
    name: input.name,
    description: input.description,
    assigned_to: input.assignedTo === undefined ? undefined : input.assignedTo || null, // "" quita la asignación
  });
  const result = await transaction(async (query) => {
    const book = await requireBook(query, input.bookId);
    await repo.update(query, "book", input.bookId, changes);
    return { book_id: input.bookId, name: input.name ?? book.name, url: url(book.slug) };
  });
  audit("update_book", { book_id: input.bookId, fields: Object.keys(changes) });
  return result;
}

// ---------------------------------------------------------------------------
// Capítulos
// ---------------------------------------------------------------------------

export async function createChapter(input: { bookId: number; name: string; description?: string }) {
  const result = await transaction(async (query) => {
    await repo.lockForInsert(query, "chapter");
    const book = await requireBook(query, input.bookId);
    const slug = uniqueSlug(slugify(input.name), await repo.findSlugs(query, "chapter", input.bookId));
    const id = await repo.insert(query, "chapter", {
      book_id: input.bookId,
      name: input.name,
      slug,
      description: input.description ?? "",
      sort: await repo.nextSort(query, "chapter", input.bookId),
    });
    await repo.incrementCount(query, input.bookId, "chapter_count");
    return { chapter_id: id, name: input.name, book_id: input.bookId, url: url(book.slug, "chapter", slug) };
  });
  audit("create_chapter", { chapter_id: result.chapter_id, book_id: input.bookId });
  return result;
}

export async function updateChapter(input: { chapterId: number; name?: string; description?: string }) {
  const changes = definedFields({ name: input.name, description: input.description });
  const result = await transaction(async (query) => {
    const chapter = await requireChapter(query, input.chapterId);
    await repo.update(query, "chapter", input.chapterId, changes);
    return {
      chapter_id: input.chapterId,
      name: input.name ?? chapter.name,
      book_id: Number(chapter.book_id),
      url: url(chapter.book_slug, "chapter", chapter.slug),
    };
  });
  audit("update_chapter", { chapter_id: input.chapterId, fields: Object.keys(changes) });
  return result;
}

// ---------------------------------------------------------------------------
// Páginas
// ---------------------------------------------------------------------------

type NewPage = { bookId?: number; chapterId?: number; name: string; description?: string; html: string };

export async function createPage(input: NewPage) {
  if ((input.bookId === undefined) === (input.chapterId === undefined)) {
    throw new UserError("indica book_id (página suelta en el libro) o chapter_id (página en un capítulo), solo uno.");
  }
  const { html, images } = await requireHtml(input.html);

  const result = await transaction(async (query) => {
    await repo.lockForInsert(query, "page");
    const bookId = input.bookId ?? Number((await requireChapter(query, input.chapterId!)).book_id);
    const book = await requireBook(query, bookId);
    const chapterId = input.chapterId ?? null; // NULL = sin capítulo; un 0 viola la llave foránea.
    const slug = uniqueSlug(slugify(input.name), await repo.findSlugs(query, "page", bookId));
    const id = await repo.insert(query, "page", {
      book_id: bookId,
      chapter_id: chapterId,
      name: input.name,
      slug,
      description: input.description ?? "",
      html,
      is_draft: false,
      sort: await repo.nextSort(query, "page", bookId, chapterId ?? 0),
    });
    await repo.incrementCount(query, bookId, "page_count");
    await attachToPage(query, id, images);
    return {
      page_id: id,
      name: input.name,
      book_id: bookId,
      chapter_id: chapterId,
      url: url(book.slug, "page", slug),
    };
  });
  audit("create_page", { page_id: result.page_id, book_id: result.book_id });
  return result;
}

const pageResult = (page: repo.PageRow, name = page.name) => ({
  page_id: Number(page.id),
  name,
  book_id: Number(page.book_id),
  chapter_id: Number(page.chapter_id) || null,
  url: url(page.book_slug, "page", page.slug),
});

type PageChanges = { pageId: number; name?: string; description?: string; html?: string; discardMedia?: boolean };

export async function updatePage(input: PageChanges) {
  const { html, images } = input.html === undefined ? { html: undefined, images: [] } : await requireHtml(input.html);
  const changes = definedFields({ name: input.name, description: input.description, html });
  const result = await transaction(async (query) => {
    const page = await requirePage(query, input.pageId);
    // El servidor de lectura entrega solo texto: quien reescribe la página no ve sus imágenes.
    if (html !== undefined && page.has_media && !input.discardMedia) {
      throw new UserError(
        "la página contiene imágenes u otros elementos multimedia que se perderían al reemplazar el contenido. " +
          "Usa append_to_page para agregar al final o, si el usuario confirma que se pueden perder, repite con discard_media=true.",
      );
    }
    await repo.update(query, "page", input.pageId, changes);
    await attachToPage(query, input.pageId, images);
    return pageResult(page, input.name);
  });
  audit("update_page", { page_id: input.pageId, fields: Object.keys(changes) });
  return result;
}

export async function appendToPage(input: { pageId: number; html: string }) {
  const { html, images } = await requireHtml(input.html);
  const result = await transaction(async (query) => {
    const page = await requirePage(query, input.pageId);
    await repo.update(query, "page", input.pageId, {}, `\n${html}`);
    await attachToPage(query, input.pageId, images);
    return pageResult(page);
  });
  audit("append_to_page", { page_id: input.pageId });
  return result;
}
