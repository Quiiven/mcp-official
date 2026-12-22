/**
 * Consultas sobre qs_media_assets (metadatos de las imágenes en R2). La tabla la crea Quiiven_backend
 * (sql/media). Aquí solo se registran, confirman y asocian imágenes: no hay DELETE.
 */
import type { Query } from "../db.js";

const ASSETS = "public.qs_media_assets";

export type NewAsset = {
  id: string;
  r2_key: string;
  public_url: string;
  status: "PENDING" | "READY";
  title: string | null;
  description: string | null;
  tags: string[];
  mime_type: string;
  width_px: number | null;
  height_px: number | null;
  size_bytes: number;
};
export type VerifiedImage = { key: string; bytes: number; type: string };

export async function insertAsset(query: Query, asset: NewAsset): Promise<void> {
  const columns = Object.keys(asset);
  await query(
    `INSERT INTO ${ASSETS} (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(asset),
  );
}

/**
 * Al guardar una página: sus imágenes, ya comprobadas en R2, pasan a READY y quedan asociadas a ella,
 * salvo que ya fueran de otra página.
 */
export async function attachToPage(query: Query, pageId: number, images: VerifiedImage[]): Promise<void> {
  for (const image of images) {
    await query(
      `UPDATE ${ASSETS}
          SET status = 'READY', size_bytes = $2, mime_type = $3,
              entity_id = CASE WHEN entity_type = 'bookstack_page' THEN entity_id ELSE $4 END,
              entity_type = 'bookstack_page', updated_at = now()
        WHERE r2_key = $1 AND status <> 'DELETED'`,
      [image.key, image.bytes, image.type, String(pageId)],
    );
  }
}
