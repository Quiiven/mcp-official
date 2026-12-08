/**
 * Autenticación Bearer del modo HTTP.
 *
 * Los tokens se guardan solo como hash SHA-256 y se comparan en tiempo constante,
 * así el token en claro no queda en memoria y la comparación no filtra información por tiempo.
 */
import type { IncomingMessage } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";

const MIN_TOKEN_LENGTH = 32;

/** Comprueba si una petición trae un token Bearer válido. */
export type Authenticator = (req: IncomingMessage) => boolean;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Crea el autenticador a partir de una lista de tokens separados por coma.
 * Lanza un Error si no hay tokens o si alguno es demasiado corto.
 */
export function createBearerAuth(rawTokens: string): Authenticator {
  const tokens = rawTokens
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new Error("Modo http: falta MCP_AUTH_TOKENS.");
  }
  if (tokens.some((t) => t.length < MIN_TOKEN_LENGTH)) {
    throw new Error(`Modo http: el token debe tener al menos ${MIN_TOKEN_LENGTH} caracteres.`);
  }
  const tokenHashes = tokens.map(sha256);

  return (req) => {
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "");
    if (!match) return false;
    const given = sha256(match[1].trim());
    return tokenHashes.some((h) => timingSafeEqual(h, given));
  };
}
