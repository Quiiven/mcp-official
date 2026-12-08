/** Formato de SKILL.md según https://agentskills.io/specification. Funciones puras. */
import { parse } from "yaml";

const FIELDS = ["name", "description", "license", "compatibility", "metadata", "allowed-tools"];

/** Campos del encabezado de SKILL.md, o null si falta o no es YAML válido. */
function frontmatter(content: string): Record<string, unknown> | null {
  const match = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(content);
  if (!match) return null;
  try {
    const data: unknown = parse(match[1], { logLevel: "silent" });
    return data !== null && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Motivo por el que SKILL.md no es válido, o null. */
export function skillProblem(skill: string, content: string): string | null {
  const data = frontmatter(content);
  if (!data) return "debe empezar con un encabezado YAML válido entre líneas ---";
  const extra = Object.keys(data).filter((k) => !FIELDS.includes(k));
  if (extra.length > 0) return `campos no permitidos: ${extra.join(", ")}. Se aceptan: ${FIELDS.join(", ")}`;
  if (data.name !== skill) return `name debe ser "${skill}", igual que la carpeta`;
  const { description, compatibility } = data;
  if (typeof description !== "string" || !description.trim() || description.length > 1024) {
    return "description debe tener entre 1 y 1024 caracteres";
  }
  if (compatibility !== undefined && (typeof compatibility !== "string" || compatibility.length > 500)) {
    return "compatibility debe ser un texto de hasta 500 caracteres";
  }
  return null;
}
