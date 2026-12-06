/**
 * Capa de consultas: todo el SQL del servidor vive aquí.
 *
 * Consultas fijas y parametrizadas sobre tres tablas; los nombres de tabla nunca vienen del
 * cliente. Devuelve filas tal cual las entrega PostgreSQL, sin lógica de negocio ni formato.
 */
import { readOnly } from "../db.js";

// Únicas tablas a las que accede el servidor.
const BOOKS = "public.qs_bookstack_books";
const CHAPTERS = "public.qs_bookstack_chapters";
const PAGES = "public.qs_bookstack_pages";

// Condiciones de visibilidad: libros no privados y páginas que no son borradores.
const BOOK_VISIBLE = "NOT coalesce(b.is_private, false)";
const PAGE_VISIBLE = "NOT coalesce(p.is_draft, false)";

// Elimina imágenes incrustadas en base64 antes de traer el HTML: pueden pesar decenas de MB.
// Solo se quitan URIs con ";base64,", para no borrar texto visible como "metadata:valor".
const HTML_WITHOUT_DATA_URIS = (col: string) =>
  `regexp_replace(coalesce(${col}, ''), 'data:[^"''\\s)]*;base64,[^"''\\s)]+', '', 'gi')`;

// Tipos de las filas (bigint llega como string; los textos pueden ser NULL).
export type Id = string | number;
type Text = string | null;
type Timestamp = Date | string | null;

export type BookRow = { id: Id; name: Text; slug: Text; description: Text };
export type BookListRow = BookRow & {
  chapter_count: number | string | null;
  page_count: number | string | null;
  updated_at: Timestamp;
  total: Id;
};
export type BookDetailRow = BookRow & { updated_at: Timestamp };
export type ChapterRow = { id: Id; name: Text; slug: Text; description: Text };
export type ChapterWithBookRow = ChapterRow & { book_id: Id; book_name: Text; book_slug: Text };
export type PageSummaryRow = { id: Id; name: Text; slug: Text; updated_at: Timestamp };
export type BookPageRow = PageSummaryRow & { chapter_id: Id | null };
export type PageRow = PageSummaryRow & {
  description: Text;
  book_id: Id;
  book_name: Text;
  book_slug: Text;
  chapter_id: Id | null;
  chapter_name: Text;
  html: string;
};
export type PageCandidateRow = PageRow & { name_match: boolean };

// ---------------------------------------------------------------------------
// Búsqueda
// ---------------------------------------------------------------------------

/** Libros visibles cuyo nombre o descripción coinciden con todas las expresiones. */
export function findBooksMatching(patterns: string[], bookId: number | null): Promise<BookRow[]> {
  return readOnly<BookRow>(
    `SELECT b.id, b.name, b.slug, b.description
       FROM ${BOOKS} b
      WHERE ${BOOK_VISIBLE}
        AND ($2::bigint IS NULL OR b.id = $2)
        AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) t
                         WHERE NOT (coalesce(b.name, '') ~* t OR coalesce(b.description, '') ~* t))
      ORDER BY b.name
      LIMIT 10`,
    [patterns, bookId],
  );
}

/** Capítulos de libros visibles cuyo nombre o descripción coinciden con todas las expresiones. */
export function findChaptersMatching(patterns: string[], bookId: number | null): Promise<ChapterWithBookRow[]> {
  return readOnly<ChapterWithBookRow>(
    `SELECT c.id, c.name, c.slug, c.description, c.book_id, b.name AS book_name, b.slug AS book_slug
       FROM ${CHAPTERS} c
       JOIN ${BOOKS} b ON b.id = c.book_id
      WHERE ${BOOK_VISIBLE}
        AND ($2::bigint IS NULL OR c.book_id = $2)
        AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) t
                         WHERE NOT (coalesce(c.name, '') ~* t OR coalesce(c.description, '') ~* t))
      ORDER BY b.name, c.sort
      LIMIT 10`,
    [patterns, bookId],
  );
}

/**
 * Páginas candidatas: filtro rápido con regex sobre el HTML sin imágenes base64 ni etiquetas
 * (así los atributos y los datos incrustados no ocupan el cupo con falsos positivos).
 * La verificación exacta sobre el texto limpio la hace la capa de servicio.
 */
export function findPageCandidates(patterns: string[], bookId: number | null, limit: number): Promise<PageCandidateRow[]> {
  return readOnly<PageCandidateRow>(
    `SELECT p.id, p.name, p.slug, p.description, p.book_id, b.name AS book_name, b.slug AS book_slug,
            p.chapter_id, c.name AS chapter_name, p.updated_at,
            (coalesce(p.name, '') ~* ALL($1::text[])) AS name_match,
            h.html
       FROM ${PAGES} p
       JOIN ${BOOKS} b ON b.id = p.book_id
       LEFT JOIN ${CHAPTERS} c ON c.id = p.chapter_id
       -- OFFSET 0 evita que se inline la subconsulta: el HTML sin base64 se calcula una vez por página.
       CROSS JOIN LATERAL (SELECT ${HTML_WITHOUT_DATA_URIS("p.html")} AS html OFFSET 0) h
      WHERE ${PAGE_VISIBLE} AND ${BOOK_VISIBLE}
        AND ($2::bigint IS NULL OR p.book_id = $2)
        AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) t
                         WHERE NOT (coalesce(p.name, '') ~* t OR coalesce(p.description, '') ~* t
                                    OR regexp_replace(h.html, '<[^>]*>', '', 'g') ~* t))
      ORDER BY name_match DESC, p.updated_at DESC NULLS LAST
      LIMIT $3`,
    [patterns, bookId, limit],
  );
}

// ---------------------------------------------------------------------------
// Libros
// ---------------------------------------------------------------------------

/** Libros visibles cuyo nombre coincide con todas las expresiones (lista vacía = sin filtro). */
export function listBooks(namePatterns: string[], limit: number, offset: number): Promise<BookListRow[]> {
  return readOnly<BookListRow>(
    `SELECT b.id, b.name, b.slug, b.description, b.chapter_count, b.page_count, b.updated_at,
            count(*) OVER () AS total
       FROM ${BOOKS} b
      WHERE ${BOOK_VISIBLE}
        AND coalesce(b.name, '') ~* ALL($1::text[])
      ORDER BY b.name
      LIMIT $2 OFFSET $3`,
    [namePatterns, limit, offset],
  );
}

/** Total de libros visibles que coinciden (para cuando el desplazamiento supera el final). */
export async function countBooks(namePatterns: string[]): Promise<number> {
  const [row] = await readOnly<{ total: Id }>(
    `SELECT count(*) AS total
       FROM ${BOOKS} b
      WHERE ${BOOK_VISIBLE}
        AND coalesce(b.name, '') ~* ALL($1::text[])`,
    [namePatterns],
  );
  return row ? Number(row.total) : 0;
}

export async function findBook(bookId: number): Promise<BookDetailRow | undefined> {
  const [book] = await readOnly<BookDetailRow>(
    `SELECT b.id, b.name, b.slug, b.description, b.updated_at
       FROM ${BOOKS} b WHERE b.id = $1 AND ${BOOK_VISIBLE}`,
    [bookId],
  );
  return book;
}

export function findChaptersByBook(bookId: number): Promise<ChapterRow[]> {
  return readOnly<ChapterRow>(
    `SELECT c.id, c.name, c.slug, c.description FROM ${CHAPTERS} c
      WHERE c.book_id = $1 ORDER BY c.sort, c.id`,
    [bookId],
  );
}

export function findPagesByBook(bookId: number): Promise<BookPageRow[]> {
  return readOnly<BookPageRow>(
    `SELECT p.id, p.name, p.slug, p.chapter_id, p.updated_at FROM ${PAGES} p
      WHERE p.book_id = $1 AND ${PAGE_VISIBLE} ORDER BY p.sort, p.id`,
    [bookId],
  );
}

// ---------------------------------------------------------------------------
// Capítulos y páginas
// ---------------------------------------------------------------------------

export async function findChapter(chapterId: number): Promise<ChapterWithBookRow | undefined> {
  const [chapter] = await readOnly<ChapterWithBookRow>(
    `SELECT c.id, c.name, c.slug, c.description, c.book_id, b.name AS book_name, b.slug AS book_slug
       FROM ${CHAPTERS} c JOIN ${BOOKS} b ON b.id = c.book_id
      WHERE c.id = $1 AND ${BOOK_VISIBLE}`,
    [chapterId],
  );
  return chapter;
}

export function findPagesByChapter(chapterId: number): Promise<PageSummaryRow[]> {
  return readOnly<PageSummaryRow>(
    `SELECT p.id, p.name, p.slug, p.updated_at FROM ${PAGES} p
      WHERE p.chapter_id = $1 AND ${PAGE_VISIBLE} ORDER BY p.sort, p.id`,
    [chapterId],
  );
}

export async function findPage(pageId: number): Promise<PageRow | undefined> {
  const [page] = await readOnly<PageRow>(
    `SELECT p.id, p.name, p.slug, p.description, p.book_id, b.name AS book_name, b.slug AS book_slug,
            p.chapter_id, c.name AS chapter_name, p.updated_at,
            ${HTML_WITHOUT_DATA_URIS("p.html")} AS html
       FROM ${PAGES} p
       JOIN ${BOOKS} b ON b.id = p.book_id
       LEFT JOIN ${CHAPTERS} c ON c.id = p.chapter_id
      WHERE p.id = $1 AND ${PAGE_VISIBLE} AND ${BOOK_VISIBLE}`,
    [pageId],
  );
  return page;
}
