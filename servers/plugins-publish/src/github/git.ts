/** Lectura del repositorio de plugins: ramas, árboles y archivos. */
import { GitHubError, UserError, github } from "./client.js";

export interface TreeFile {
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
  root: string;
  /** Todas las entradas (archivos y carpetas), por ruta. */
  entries: Map<string, TreeFile>;
}

export const isFile = (e: TreeFile) => e.type === "blob" && (e.mode === "100644" || e.mode === "100755");

export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Commit actual de una rama, o null si no existe. */
export async function branchHead(branch: string): Promise<string | null> {
  try {
    return (await github<{ object: { sha: string } }>("GET", `/git/ref/heads/${encodePath(branch)}`)).object.sha;
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return null;
    throw err;
  }
}

export async function requireHead(branch: string): Promise<string> {
  const head = await branchHead(branch);
  if (!head) throw new UserError(`No existe la rama ${branch}.`);
  return head;
}

export async function snapshot(branch: string, knownHead?: string): Promise<Snapshot> {
  const head = knownHead ?? (await requireHead(branch));
  const root = (await github<{ tree: { sha: string } }>("GET", `/git/commits/${head}`)).tree.sha;
  const tree = await github<{ tree: TreeFile[]; truncated: boolean }>("GET", `/git/trees/${root}?recursive=1`);
  // Con una lista incompleta se darían por inexistentes skills que sí existen.
  if (tree.truncated) throw new UserError("El repositorio es demasiado grande para leerlo completo.");
  return { branch, head, root, entries: new Map(tree.tree.map((e) => [e.path, e])) };
}

export async function readBlob(sha: string): Promise<Buffer> {
  const blob = await github<{ content: string }>("GET", `/git/blobs/${sha}`);
  return Buffer.from(blob.content, "base64");
}
