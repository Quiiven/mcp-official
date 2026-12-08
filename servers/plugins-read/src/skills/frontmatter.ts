/** Encabezado YAML de SKILL.md. Función pura. */
import { parse } from "yaml";

/** Campos del encabezado de SKILL.md, o null si falta o no es YAML válido. */
export function frontmatter(content: string): Record<string, unknown> | null {
  const match = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(content);
  if (!match) return null;
  try {
    const data: unknown = parse(match[1], { logLevel: "silent" });
    return data !== null && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
