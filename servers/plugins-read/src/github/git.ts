/** Lectura del repositorio de plugins: ramas, árboles y archivos. */
import { GitHubError, UserError, github } from "./client.js";

interface TreeFile {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size?: number;
}

/** Fotografía de una rama en un commit. */
export interface Snapshot {
  branch: string;
  head: string;
  /** Todas las entradas (archivos y carpetas), por ruta. */
  entries: Map<string, TreeFile>;
}

export const isFile = (e: TreeFile) => e.type === "blob" && (e.mode === "100644" || e.mode === "100755");

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Commit actual de una rama, o null si no existe. */
async function branchHead(branch: string): Promise<string | null> {
  try {
    return (await github<{ object: { sha: string } }>(`/git/ref/heads/${encodePath(branch)}`)).object.sha;
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return null;
    throw err;
  }
}

async function requireHead(branch: string): Promise<string> {
  const head = await branchHead(branch);
  if (!head) throw new UserError(`No existe la rama ${branch}.`);
  return head;
}

export async function snapshot(branch: string): Promise<Snapshot> {
  const head = await requireHead(branch);
  const root = (await github<{ tree: { sha: string } }>(`/git/commits/${head}`)).tree.sha;
  const tree = await github<{ tree: TreeFile[]; truncated: boolean }>(`/git/trees/${root}?recursive=1`);
  // Con una lista incompleta se darían por inexistentes skills que sí existen.
  if (tree.truncated) throw new UserError("El repositorio es demasiado grande para leerlo completo.");
  return { branch, head, entries: new Map(tree.tree.map((e) => [e.path, e])) };
}

// Un blob nunca cambia de contenido, así que se puede guardar por su sha.
const MAX_CACHED_BYTES = 10_000_000;
const cache = new Map<string, Buffer>();
let cachedBytes = 0;

export async function readBlob(sha: string): Promise<Buffer> {
  const hit = cache.get(sha);
  if (hit) return hit;
  const blob = await github<{ content: string }>(`/git/blobs/${sha}`);
  const bytes = Buffer.from(blob.content, "base64");
  if (!cache.has(sha)) {
    cachedBytes += bytes.length;
    cache.set(sha, bytes);
    for (const [key, old] of cache) {
      if (cachedBytes <= MAX_CACHED_BYTES) break;
      cache.delete(key);
      cachedBytes -= old.length;
    }
  }
  return bytes;
}
