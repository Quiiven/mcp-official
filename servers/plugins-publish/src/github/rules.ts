/** Reglas sobre lo que se puede publicar. Funciones puras: devuelven el motivo del rechazo o null. */

/** Rutas relativas, con "/" y sin segmentos especiales. */
export function pathProblem(path: string): string | null {
  const parts = path.split("/");
  if (/[\\\0-\x1f]/.test(path) || parts.some((p) => p === "" || p === "." || p === "..")) {
    return "la ruta debe ser relativa a la raíz del repositorio, por ejemplo src/app.ts";
  }
  return null;
}

/** Automatizaciones y archivos de credenciales no se publican. */
export function protectedProblem(path: string): string | null {
  const parts = path.toLowerCase().split("/");
  const name = parts[parts.length - 1];
  if (parts.includes(".git")) return "la carpeta .git está protegida";
  if (parts[0] === ".github" && ["workflows", "actions"].includes(parts[1])) {
    return "las automatizaciones de GitHub no se modifican desde aquí";
  }
  if (/^\.env(\..+)?$/.test(name) && name !== ".env.example") return "los archivos .env no se publican";
  if (/\.(pem|key|p12|pfx)$/.test(name) || /^id_(rsa|ed25519|ecdsa)$/.test(name)) {
    return "los archivos de claves no se publican";
  }
  return null;
}

const SECRETS = [
  /\bgh[pousr]_[A-Za-z0-9]{36,}/,
  /\bgithub_pat_[A-Za-z0-9_]{50,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export function secretProblem(content: string): string | null {
  return SECRETS.some((re) => re.test(content)) ? "el contenido parece incluir una credencial" : null;
}
