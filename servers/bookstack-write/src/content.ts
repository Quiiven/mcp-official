/** Contenido: limpieza del HTML recibido y generación de slugs. Funciones puras, sin acceso a datos. */
import sanitizeHtml from "sanitize-html";

/**
 * Deja solo HTML de documento. El contenido se mostrará a otras personas, así que se eliminan
 * scripts, estilos, manejadores de eventos, iframes y enlaces "javascript:".
 */
export function cleanHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, "img", "del", "ins"],
    allowedAttributes: {
      "*": ["id"],
      a: ["href", "title"],
      img: ["src", "alt", "title", "width", "height"],
      code: ["class"], // lenguaje del bloque: class="language-sql"
      th: ["colspan", "rowspan"],
      td: ["colspan", "rowspan"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
  }).trim();
}

/** Indica si el HTML, ya limpio, tiene algo visible. */
export function hasContent(html: string): boolean {
  return /<img\b/i.test(html) || html.replace(/<[^>]*>|&nbsp;|\s/gi, "") !== "";
}

export function slugify(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
  return slug || "sin-titulo";
}

/** Agrega -2, -3… hasta que el slug no esté en uso. */
export function uniqueSlug(base: string, taken: Iterable<string | null>): string {
  const used = new Set(taken);
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}
