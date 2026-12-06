/**
 * Capa de consultas: todo el SQL del servidor vive aquí.
 *
 * Consultas parametrizadas sobre tres tablas; los nombres de tabla y columna son constantes de
 * este archivo, nunca vienen del cliente. No hay DELETE. Todas las funciones reciben el `query`
 * de una transacción abierta por la capa de servicio.
 */
import type { Query } from "../db.js";

// Únicas tablas a las que accede el servidor.
const TABLES = {
  book: "public.qs_bookstack_books",
  chapter: "public.qs_bookstack_chapters",
  page: "public.qs_bookstack_pages",
} as const;
export type Entity = keyof typeof TABLES;

// Igual que en el servidor de lectura: los libros privados y los borradores no existen para el MCP.
const BOOK_VISIBLE = "NOT coalesce(b.is_private, false)";
const PAGE_VISIBLE = "NOT coalesce(p.is_draft, false)";

export type Id = string | number; // bigint llega como string
export type BookRow = { id: Id; name: string | null; slug: string | null };
export type ChapterRow = BookRow & { book_id: Id; book_slug: string | null };
export type PageRow = BookRow & { book_id: Id; book_slug: string | null; chapter_id: Id | null; has_media: boolean };
type Values = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Lectura (FOR UPDATE: nadie más modifica la fila hasta que termine la transacción)
// ---------------------------------------------------------------------------

export async function findBook(query: Query, id: number): Promise<BookRow | undefined> {
  const [row] = await query<BookRow>(
    `SELECT b.id, b.name, b.slug FROM ${TABLES.book} b WHERE b.id = $1 AND ${BOOK_VISIBLE} FOR UPDATE`,
    [id],
  );
  return row;
}

export async function findChapter(query: Query, id: number): Promise<ChapterRow | undefined> {
  const [row] = await query<ChapterRow>(
    `SELECT c.id, c.name, c.slug, c.book_id, b.slug AS book_slug
       FROM ${TABLES.chapter} c JOIN ${TABLES.book} b ON b.id = c.book_id
      WHERE c.id = $1 AND ${BOOK_VISIBLE} FOR UPDATE OF c`,
    [id],
  );
  return row;
}

export async function findPage(query: Query, id: number): Promise<PageRow | undefined> {
  const [row] = await query<PageRow>(
    `SELECT p.id, p.name, p.slug, p.book_id, b.slug AS book_slug, p.chapter_id,
            coalesce(p.html, '') ~* '<(img|iframe|video|audio|embed|object|svg)|drawio-diagram' AS has_media
       FROM ${TABLES.page} p JOIN ${TABLES.book} b ON b.id = p.book_id
      WHERE p.id = $1 AND ${PAGE_VISIBLE} AND ${BOOK_VISIBLE} FOR UPDATE OF p`,
    [id],
  );
  return row;
}

/** Slugs en uso: entre todos los libros o, para capítulos y páginas, dentro del libro. */
export async function findSlugs(query: Query, entity: Entity, bookId?: number): Promise<(string | null)[]> {
  const rows =
    entity === "book"
      ? await query<{ slug: string | null }>(`SELECT slug FROM ${TABLES.book}`)
      : await query<{ slug: string | null }>(`SELECT slug FROM ${TABLES[entity]} WHERE book_id = $1`, [bookId]);
  return rows.map((r) => r.slug);
}

/** Siguiente posición al final del libro (capítulos) o del capítulo (páginas; 0 = sin capítulo). */
export async function nextSort(query: Query, entity: "chapter" | "page", bookId: number, chapterId = 0): Promise<number> {
  const sql = `SELECT coalesce(max(sort), 0) + 1 AS sort FROM ${TABLES[entity]} WHERE book_id = $1`;
  const [row] =
    entity === "chapter"
      ? await query<{ sort: Id }>(sql, [bookId])
      : await query<{ sort: Id }>(`${sql} AND coalesce(chapter_id, 0) = $2`, [bookId, chapterId]);
  return Number(row.sort);
}

// ---------------------------------------------------------------------------
// Escritura
// ---------------------------------------------------------------------------

/** Impide que otro proceso inserte en la tabla hasta el fin de la transacción (leer sigue permitido). */
export async function lockForInsert(query: Query, entity: Entity): Promise<void> {
  await query(`LOCK TABLE ${TABLES[entity]} IN SHARE ROW EXCLUSIVE MODE`);
}

/** Columnas de la tabla y si la base les asigna un valor por defecto. */
async function findColumns(query: Query, entity: Entity): Promise<Map<string, boolean>> {
  const rows = await query<{ name: string; has_default: boolean }>(
    `SELECT attname AS name, (atthasdef OR attidentity <> '') AS has_default
       FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`,
    [TABLES[entity]],
  );
  return new Map(rows.map((r) => [r.name, r.has_default]));
}

/**
 * Inserta una fila y devuelve su id. Requiere lockForInsert().
 * Si la base no genera el id (columna sin secuencia) se usa el mayor existente más uno;
 * el bloqueo de la tabla evita que dos inserciones obtengan el mismo.
 */
export async function insert(query: Query, entity: Entity, values: Values): Promise<number> {
  const table = TABLES[entity];
  const columns = await findColumns(query, entity);
  const names = Object.keys(values);
  const expressions = names.map((_, i) => `$${i + 1}`);
  if (!columns.get("id")) {
    names.push("id");
    expressions.push(`(SELECT coalesce(max(id), 0) + 1 FROM ${table})`);
  }
  for (const column of ["created_at", "updated_at"].filter((c) => columns.has(c))) {
    names.push(column);
    expressions.push("now()");
  }
  const [row] = await query<{ id: Id }>(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${expressions.join(", ")}) RETURNING id`,
    Object.values(values),
  );
  return Number(row.id);
}

/** Actualiza las columnas indicadas de una fila. `appendHtml` se agrega al final del HTML existente. */
export async function update(query: Query, entity: Entity, id: number, values: Values, appendHtml?: string): Promise<void> {
  const columns = await findColumns(query, entity);
  const params: unknown[] = [id, ...Object.values(values)];
  const sets = Object.keys(values).map((name, i) => `${name} = $${i + 2}`);
  if (appendHtml !== undefined) {
    params.push(appendHtml);
    sets.push(`html = coalesce(html, '') || $${params.length}::text`);
  }
  if (columns.has("updated_at")) sets.push("updated_at = now()");
  await query(`UPDATE ${TABLES[entity]} SET ${sets.join(", ")} WHERE id = $1`, params);
}

/** Suma uno al contador de capítulos o páginas del libro. */
export async function incrementCount(query: Query, bookId: number, column: "chapter_count" | "page_count"): Promise<void> {
  await query(`UPDATE ${TABLES.book} SET ${column} = coalesce(${column}, 0) + 1 WHERE id = $1`, [bookId]);
}
