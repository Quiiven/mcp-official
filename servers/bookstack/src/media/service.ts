/** Búsqueda de imágenes por sus metadatos. No contiene SQL ni conoce el protocolo MCP. */
import { UserError } from "../bookstack/service.js";
import { parseTerms, termToPgRegex } from "../text.js";
import * as repo from "./repository.js";

type Search = {
  query?: string;
  tags?: string[];
  entityType?: string;
  entityId?: string;
  limit?: number;
  offset?: number;
};

export async function searchImages(input: Search) {
  if (input.entityId && !input.entityType) throw new UserError("indica entity_type junto con entity_id.");
  const terms = parseTerms(input.query ?? "");
  if (input.query && terms.length === 0) {
    throw new UserError("la búsqueda debe tener al menos una palabra de 2 o más letras.");
  }
  const limit = input.limit ?? 20;
  const offset = input.offset ?? 0;
  const rows = await repo.findImages(
    {
      patterns: terms.map(termToPgRegex),
      tags: (input.tags ?? []).map((t) => t.toLowerCase()), // se guardan en minúsculas
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
    },
    limit,
    offset,
  );
  return { offset, next_offset: rows.length > limit ? offset + limit : null, images: rows.slice(0, limit) };
}

export async function getImage(id: string) {
  const image = await repo.findImage(id);
  if (!image) throw new UserError(`no existe la imagen ${id}.`);
  return image;
}
