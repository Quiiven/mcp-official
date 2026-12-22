/**
 * Consultas sobre las imágenes (metadatos en PostgreSQL, archivos en Cloudflare R2).
 *
 * Solo imágenes READY, nunca r2_key. Igual que con las páginas, no se muestran las que pertenecen a un
 * libro privado, a una página en borrador o a contenido eliminado.
 */
import { readOnly } from "../db.js";

const VIEW = "public.v_media_assets_ready";
const TABLE = "public.qs_media_assets";
const BOOKS = "public.qs_bookstack_books";
const PAGES = "public.qs_bookstack_pages";

const FIELDS = "m.id, m.public_url, m.title, m.description, m.tags, m.entity_type, m.entity_id, m.extra_metadata";

const VISIBLE = `CASE m.entity_type
    WHEN 'bookstack_page' THEN EXISTS (
      SELECT 1 FROM ${PAGES} p JOIN ${BOOKS} b ON b.id = p.book_id
       WHERE p.id::text = m.entity_id AND NOT coalesce(p.is_draft, false) AND NOT coalesce(b.is_private, false))
    WHEN 'bookstack_book' THEN EXISTS (
      SELECT 1 FROM ${BOOKS} b WHERE b.id::text = m.entity_id AND NOT coalesce(b.is_private, false))
    ELSE true
  END`;

export type ImageRow = {
  id: string;
  public_url: string;
  title: string | null;
  description: string | null;
  tags: string[] | null;
  entity_type: string | null;
  entity_id: string | null;
  extra_metadata: Record<string, unknown> | null;
};
export type ImageFilters = { patterns: string[]; tags: string[]; entityType: string | null; entityId: string | null };

let source: string | undefined;

/** La vista de solo lectura si existe; si no, la tabla con el mismo filtro. */
async function readySource(): Promise<string> {
  if (source === undefined) {
    const [row] = await readOnly<{ has_view: boolean }>("SELECT to_regclass($1) IS NOT NULL AS has_view", [VIEW]);
    source = row.has_view ? VIEW : `(SELECT * FROM ${TABLE} WHERE status = 'READY')`;
  }
  return source;
}

/** Pide una fila más que `limit` para saber si hay otra página de resultados. */
export async function findImages(filters: ImageFilters, limit: number, offset: number): Promise<ImageRow[]> {
  return readOnly<ImageRow>(
    `SELECT ${FIELDS} FROM ${await readySource()} m
      WHERE ${VISIBLE}
        AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) t
                         WHERE concat_ws(' ', m.title, m.description, array_to_string(m.tags, ' ')) !~* t)
        AND m.tags @> $2::text[]
        AND ($3::text IS NULL OR m.entity_type = $3)
        AND ($4::text IS NULL OR m.entity_id = $4)
      ORDER BY m.created_at DESC, m.id
      LIMIT $5 OFFSET $6`,
    [filters.patterns, filters.tags, filters.entityType, filters.entityId, limit + 1, offset],
  );
}

export async function findImage(id: string): Promise<ImageRow | undefined> {
  const [row] = await readOnly<ImageRow>(
    `SELECT ${FIELDS} FROM ${await readySource()} m WHERE m.id = $1::uuid AND ${VISIBLE}`,
    [id],
  );
  return row;
}
