/** Texto: HTML a texto plano, búsqueda sin acentos y fragmentos. Funciones puras, sin acceso a datos. */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", laquo: "«", raquo: "»", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’",
  bull: "•", middot: "·", iexcl: "¡", iquest: "¿", deg: "°", copy: "©", reg: "®", euro: "€",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", uuml: "ü",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", Uuml: "Ü",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[e] ?? m;
  });
}

/** Convierte el HTML de una página en texto legible (títulos con #, listas con -, tablas con |). */
export function htmlToText(html: string): string {
  // Los saltos de línea del código HTML no son visibles; los visibles vienen de las etiquetas.
  let s = html.replace(/\s+/g, " ");
  s = s.replace(/<(script|style)[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(/<h([1-6])[^>]*>/gi, (_m, n: string) => `\n\n${"#".repeat(Number(n))} `);
  s = s.replace(/<li[^>]*>/gi, "\n- ");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/t[dh]\s*>/gi, " | ");
  s = s.replace(/<\/(p|div|h[1-6]|li|tr|table|ul|ol|pre|blockquote)\s*>/gi, "\n");
  s = s.replace(/<[^>]*>/g, "");
  s = decodeEntities(s);
  return s
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Minúsculas y sin acentos, conservando la longitud (para ubicar posiciones en el texto original). */
export function fold(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const f = ch.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    out += f.length > 0 ? f[0] : ch;
  }
  return out;
}

/** Letras para las que la búsqueda en la BD tolera acentos (vocales, ñ, ç, ý, š, ž). */
const ACCENTED_BASES = "aceinosuyz";

/**
 * Para cada letra de ACCENTED_BASES, sus variantes acentuadas (mayúsculas y minúsculas) del rango
 * latino U+00C0–U+017F: las mismas que fold() reduce a esa letra, para que la BD encuentre lo mismo
 * que luego verifica matchesAll(). Se listan las mayúsculas de forma explícita porque ~* no pliega
 * mayúsculas fuera de ASCII con collation "C".
 */
const ACCENT_CLASSES: Record<string, string> = (() => {
  const variants: Record<string, Set<string>> = {};
  for (let cp = 0xc0; cp <= 0x17f; cp++) {
    const ch = String.fromCodePoint(cp);
    const base = fold(ch);
    if (base.length === 1 && ACCENTED_BASES.includes(base)) (variants[base] ??= new Set([base, base.toUpperCase()])).add(ch);
  }
  const classes: Record<string, string> = {};
  for (const [base, set] of Object.entries(variants)) {
    const entityLetters = `${base}${base.toUpperCase()}`;
    classes[base] =
      `(?:[${[...set].join("")}]|&[${entityLetters}](?:acute|grave|uml|circ|tilde|ring|cedil|caron);)`;
  }
  return classes;
})();

/** Expresión regular de Postgres (insensible a mayúsculas con ~*) que tolera acentos. */
export function termToPgRegex(term: string): string {
  let out = "";
  for (const ch of fold(term)) {
    if (ACCENT_CLASSES[ch]) out += ACCENT_CLASSES[ch];
    else if (/[\\^$.|?*+()[\]{}]/.test(ch)) out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

export function parseTerms(query: string): string[] {
  const terms = fold(query)
    .split(/\s+/)
    .map((t) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((t) => t.length >= 2);
  return [...new Set(terms)].slice(0, 8);
}

export function matchesAll(haystack: string, terms: string[]): boolean {
  const f = fold(haystack);
  return terms.every((t) => f.includes(t));
}

/** Fragmento de texto alrededor de la primera coincidencia. */
export function snippet(text: string, terms: string[], radius = 220): string | undefined {
  const f = fold(text);
  let pos = -1;
  for (const t of terms) {
    const i = f.indexOf(t);
    if (i !== -1 && (pos === -1 || i < pos)) pos = i;
  }
  if (pos === -1) return undefined;
  let start = Math.max(0, pos - radius);
  let end = Math.min(text.length, pos + radius * 2);
  if (start > 0) {
    const sp = text.indexOf(" ", start);
    if (sp !== -1 && sp < pos) start = sp + 1;
  }
  if (end < text.length) {
    const sp = text.lastIndexOf(" ", end);
    if (sp > pos) end = sp;
  }
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${body}${end < text.length ? "…" : ""}`;
}
