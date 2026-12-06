/**
 * Lógica funcional de BookStack: arma las respuestas a partir de las filas del repositorio
 * (verificación de coincidencias, fragmentos, paginación, índices y enlaces).
 * No contiene SQL ni conoce el protocolo MCP.
 */
import { config } from "../config.js";
import { fold, htmlToText, matchesAll, parseTerms, snippet, termToPgRegex } from "../text.js";
import * as repo from "./repository.js";

/** Error causado por la petición del usuario: su mensaje sí se puede mostrar al cliente. */
export class UserError extends Error {}

const toId = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** BookStack guarda chapter_id = 0 en las páginas que no están en un capítulo. */
const toChapterId = (v: unknown) => toId(v) || null;

function bookUrl(bookSlug: unknown) {
  const base = config.bookstackUrl;
  return base && bookSlug ? `${base}/books/${bookSlug}` : undefined;
}
function chapterUrl(bookSlug: unknown, chapterSlug: unknown) {
  const base = config.bookstackUrl;
  return base && bookSlug && chapterSlug ? `${base}/books/${bookSlug}/chapter/${chapterSlug}` : undefined;
}
function pageUrl(bookSlug: unknown, pageSlug: unknown) {
  const base = config.bookstackUrl;
  return base && bookSlug && pageSlug ? `${base}/books/${bookSlug}/page/${pageSlug}` : undefined;
}

// ---------------------------------------------------------------------------

export async function searchBookstack(input: { query: string; bookId?: number; limit?: number }) {
  const terms = parseTerms(input.query);
  if (terms.length === 0) throw new UserError("la búsqueda debe tener al menos una palabra de 2 o más letras.");
  const patterns = terms.map(termToPgRegex);
  const max = input.limit ?? 10;
  const bookId = input.bookId ?? null;

  const [books, chapters, pageCandidates] = await Promise.all([
    repo.findBooksMatching(patterns, bookId),
    repo.findChaptersMatching(patterns, bookId),
    repo.findPageCandidates(patterns, bookId, max * 3),
  ]);

  const pages = [];
  for (const p of pageCandidates) {
    const text = htmlToText(String(p.html ?? ""));
    const name = String(p.name ?? "");
    const description = String(p.description ?? "");
    if (!matchesAll(`${name}\n${description}\n${text}`, terms)) continue; // coincidía solo dentro de etiquetas
    pages.push({
      page_id: toId(p.id),
      name,
      book_id: toId(p.book_id),
      book: p.book_name,
      chapter_id: toChapterId(p.chapter_id),
      chapter: p.chapter_name ?? undefined,
      updated_at: p.updated_at,
      snippet: snippet(text, terms) ?? (description || undefined),
      url: pageUrl(p.book_slug, p.slug),
    });
    if (pages.length >= max) break;
  }

  return {
    query: input.query,
    books: books.map((b) => ({
      book_id: toId(b.id),
      name: b.name,
      description: b.description || undefined,
      url: bookUrl(b.slug),
    })),
    chapters: chapters.map((c) => ({
      chapter_id: toId(c.id),
      name: c.name,
      description: c.description || undefined,
      book_id: toId(c.book_id),
      book: c.book_name,
      url: chapterUrl(c.book_slug, c.slug),
    })),
    pages,
  };
}

// ---------------------------------------------------------------------------

export async function listBooks(input: { nameContains?: string; limit?: number; offset?: number }) {
  const max = input.limit ?? 100;
  const skip = input.offset ?? 0;
  const filter = input.nameContains?.trim() ?? "";
  let patterns: string[] = [];
  if (filter) {
    // Si el filtro no tiene palabras de 2+ letras (p. ej. "C"), se usa el texto completo.
    const terms = parseTerms(filter);
    patterns = (terms.length > 0 ? terms : [fold(filter)]).map(termToPgRegex);
  }

  const rows = await repo.listBooks(patterns, max, skip);
  // Si el desplazamiento supera el final no llega ninguna fila con el total: se cuenta aparte.
  const total = rows.length > 0 ? Number(rows[0].total) : skip > 0 ? await repo.countBooks(patterns) : 0;

  return {
    total,
    offset: skip,
    next_offset: skip + rows.length < total ?skip + rows.length : null,
    books: rows.map((b) => ({
      book_id: toId(b.id),
      name: b.name,
      description: b.description || undefined,
      chapters: b.chapter_count,
      pages: b.page_count,
      updated_at: b.updated_at,
      url: bookUrl(b.slug),
    })),
  };
}

// ---------------------------------------------------------------------------

export async function getBookIndex(bookId: number) {
  const book = await repo.findBook(bookId);
  if (!book) throw new UserError(`no existe el libro ${bookId}.`);

  const [chapters, pages] = await Promise.all([repo.findChaptersByBook(bookId), repo.findPagesByBook(bookId)]);

  const pageItem = (p: repo.BookPageRow) => ({
    page_id: toId(p.id),
    name: p.name,
    updated_at: p.updated_at,
    url: pageUrl(book.slug, p.slug),
  });

  // Las páginas sin capítulo (chapter_id NULL o 0) o con un capítulo que no está en el libro
  // van a pages_without_chapter, para que ninguna quede fuera del índice.
  const pagesByChapter = new Map<string, repo.BookPageRow[]>(chapters.map((c) => [String(c.id), []]));
  const pagesWithoutChapter: repo.BookPageRow[] = [];
  for (const p of pages) {
    const chapterPages = toChapterId(p.chapter_id) === null ? undefined : pagesByChapter.get(String(p.chapter_id));
    (chapterPages ?? pagesWithoutChapter).push(p);
  }

  return {
    book_id: toId(book.id),
    name: book.name,
    description: book.description || undefined,
    updated_at: book.updated_at,
    url: bookUrl(book.slug),
    pages_without_chapter: pagesWithoutChapter.map(pageItem),
    chapters: chapters.map((c) => ({
      chapter_id: toId(c.id),
      name: c.name,
      description: c.description || undefined,
      url: chapterUrl(book.slug, c.slug),
      pages: (pagesByChapter.get(String(c.id)) ?? []).map(pageItem),
    })),
  };
}

// ---------------------------------------------------------------------------

export async function getChapter(chapterId: number) {
  const chapter = await repo.findChapter(chapterId);
  if (!chapter) throw new UserError(`no existe el capítulo ${chapterId}.`);

  const pages = await repo.findPagesByChapter(chapterId);

  return {
    chapter_id: toId(chapter.id),
    name: chapter.name,
    description: chapter.description || undefined,
    book_id: toId(chapter.book_id),
    book: chapter.book_name,
    url: chapterUrl(chapter.book_slug, chapter.slug),
    pages: pages.map((p) => ({
      page_id: toId(p.id),
      name: p.name,
      updated_at: p.updated_at,
      url: pageUrl(chapter.book_slug, p.slug),
    })),
  };
}

// ---------------------------------------------------------------------------

export async function readPage(input: { pageId: number; offset?: number; maxChars?: number }) {
  const page = await repo.findPage(input.pageId);
  if (!page) throw new UserError(`no existe la página ${input.pageId}.`);

  const text = htmlToText(String(page.html ?? ""));
  const start = Math.min(input.offset ?? 0, text.length);
  const end = Math.min(text.length, start + (input.maxChars ?? 20_000));

  return {
    page_id: toId(page.id),
    name: page.name,
    book_id: toId(page.book_id),
    book: page.book_name,
    chapter_id: toChapterId(page.chapter_id),
    chapter: page.chapter_name ?? undefined,
    updated_at: page.updated_at,
    url: pageUrl(page.book_slug, page.slug),
    total_chars: text.length,
    offset: start,
    next_offset: end < text.length ? end : null,
    content: text.slice(start, end),
  };
}
