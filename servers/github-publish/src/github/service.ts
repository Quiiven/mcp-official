/** Lógica funcional (Gitflow): commits en ramas de trabajo nacidas de test y pull requests hacia test. */
import { TARGET_BRANCH } from "../config.js";
import { GitHubError, UserError, github } from "./client.js";
import { pathProblem, protectedProblem, secretProblem } from "./rules.js";

const MAX_READ_BYTES = 500_000;

interface TreeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size?: number;
}

export interface FileChange {
  path: string;
  content?: string;
  delete?: boolean;
}

function audit(action: string, data: Record<string, unknown>) {
  console.error(JSON.stringify({ audit: action, at: new Date().toISOString(), ...data }));
}

/** Ejecuta una llamada y traduce los códigos HTTP esperados a un mensaje para el usuario. */
async function expecting<T>(call: Promise<T>, messages: Record<number, string>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof GitHubError && messages[err.status]) {
      console.error(err.message);
      throw new UserError(messages[err.status]);
    }
    throw err;
  }
}

/** Commit actual de una rama, o null si la rama no existe. */
async function branchHead(repo: string, branch: string): Promise<string | null> {
  try {
    const ref = await github<{ object: { sha: string } }>(repo, "GET", `/git/ref/heads/${encodePath(branch)}`);
    return ref.object.sha;
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return null;
    throw err;
  }
}

async function targetHead(repo: string): Promise<string> {
  const head = await branchHead(repo, TARGET_BRANCH);
  if (!head) throw new UserError(`${repo} no tiene rama ${TARGET_BRANCH}. Se puede crear con create_test_branch.`);
  return head;
}

async function workHead(repo: string, branch: string): Promise<string> {
  const head = await branchHead(repo, branch);
  if (!head) throw new UserError(`No existe la rama ${branch} en ${repo}. Se puede crear con create_branch.`);
  return head;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

async function treeOf(repo: string, commit: string): Promise<string> {
  return (await github<{ tree: { sha: string } }>(repo, "GET", `/git/commits/${commit}`)).tree.sha;
}

/** Lector de carpetas con caché, para no pedir dos veces la misma carpeta. */
function treeReader(repo: string, rootSha: string) {
  const cache = new Map<string, Promise<TreeEntry[]>>();
  const list = (sha: string) => {
    let entries = cache.get(sha);
    if (!entries) {
      entries = github<{ tree: TreeEntry[] }>(repo, "GET", `/git/trees/${sha}`).then((t) => t.tree);
      cache.set(sha, entries);
    }
    return entries;
  };
  const find = async (path: string): Promise<TreeEntry | null> => {
    const parts = path.split("/");
    let sha = rootSha;
    for (let i = 0; i < parts.length; i++) {
      const entry = (await list(sha)).find((e) => e.path === parts[i]);
      if (!entry) return null;
      if (i === parts.length - 1) return entry;
      if (entry.type !== "tree") throw new UserError(`${path}: "${parts.slice(0, i + 1).join("/")}" no es una carpeta.`);
      sha = entry.sha;
    }
    return null;
  };
  return { list, find };
}

const isFile = (e: TreeEntry) => e.mode === "100644" || e.mode === "100755";

export async function getStatus(repo: string) {
  const { default_branch } = await github<{ default_branch: string }>(repo, "GET", "");
  const head = await branchHead(repo, TARGET_BRANCH);
  if (!head) return { repo, branch: TARGET_BRANCH, exists: false, default_branch };
  const diff = await github<{ ahead_by: number; behind_by: number }>(
    repo,
    "GET",
    `/compare/${encodeURIComponent(default_branch)}...${head}`,
  );
  return {
    repo,
    branch: TARGET_BRANCH,
    exists: true,
    head_sha: head,
    default_branch,
    commits_ahead: diff.ahead_by,
    commits_behind: diff.behind_by,
  };
}

/** Contenido de un archivo o listado de una carpeta, junto con el commit leído. */
export async function readPath(repo: string, branch: string, path: string) {
  const head = branch === TARGET_BRANCH ? await targetHead(repo) : await workHead(repo, branch);
  const root = await treeOf(repo, head);
  const tree = treeReader(repo, root);
  const base = { repo, branch, head_sha: head, path };
  const listing = async (sha: string) => ({
    ...base,
    entries: (await tree.list(sha)).map((e) => (e.type === "tree" ? `${e.path}/` : e.path)),
  });

  if (path === "") return listing(root);
  const problem = pathProblem(path);
  if (problem) throw new UserError(`${path}: ${problem}.`);
  const entry = await tree.find(path);
  if (!entry) throw new UserError(`No existe ${path} en la rama ${branch}.`);
  if (entry.type === "tree") return listing(entry.sha);
  if (!isFile(entry)) throw new UserError(`${path} es un enlace o un submódulo.`);
  if ((entry.size ?? 0) > MAX_READ_BYTES) throw new UserError(`${path} supera ${MAX_READ_BYTES} bytes.`);

  const blob = await github<{ content: string }>(repo, "GET", `/git/blobs/${entry.sha}`);
  const bytes = Buffer.from(blob.content, "base64");
  if (bytes.includes(0)) throw new UserError(`${path} es un archivo binario.`);
  return { ...base, content: bytes.toString("utf8") };
}

export async function createTestBranch(repo: string) {
  const { default_branch } = await github<{ default_branch: string }>(repo, "GET", "");
  const sha = await branchHead(repo, default_branch);
  if (!sha) throw new UserError(`${repo} todavía no tiene commits.`);
  await expecting(github(repo, "POST", "/git/refs", { ref: `refs/heads/${TARGET_BRANCH}`, sha }), {
    422: `No se pudo crear: probablemente ${TARGET_BRANCH} ya existe.`,
  });
  audit("create_test_branch", { repo, sha });
  return { repo, branch: TARGET_BRANCH, head_sha: sha, created_from: default_branch };
}

/** Crea una rama de trabajo a partir de test. */
export async function createBranch(repo: string, branch: string) {
  const sha = await targetHead(repo);
  await expecting(github(repo, "POST", "/git/refs", { ref: `refs/heads/${branch}`, sha }), {
    422: `No se pudo crear: probablemente la rama ${branch} ya existe.`,
  });
  audit("create_branch", { repo, branch, sha });
  return { repo, branch, head_sha: sha, created_from: TARGET_BRANCH };
}

/** Guarda todos los cambios en un solo commit de la rama de trabajo: se aplican todos o ninguno. */
export async function commitFiles(
  repo: string,
  branch: string,
  expectedHead: string,
  message: string,
  files: FileChange[],
) {
  const paths = new Set<string>();
  for (const f of files) {
    const problem =
      pathProblem(f.path) ??
      protectedProblem(f.path) ??
      (paths.has(f.path) ? "la ruta está repetida" : null) ??
      ((f.content !== undefined) === (f.delete === true) ? "indica content o delete, solo uno" : null) ??
      secretProblem(f.content ?? "");
    if (problem) throw new UserError(`${f.path}: ${problem}.`);
    paths.add(f.path);
  }

  const stale = `La rama ${branch} cambió desde que la leíste. Lee de nuevo los archivos y vuelve a intentarlo.`;
  const head = await workHead(repo, branch);
  if (head !== expectedHead) throw new UserError(`${stale} Commit actual: ${head}.`);

  const root = await treeOf(repo, head);
  const reader = treeReader(repo, root);
  const entries = [];
  for (const f of files) {
    const current = await reader.find(f.path);
    if (current && !isFile(current)) throw new UserError(`${f.path} es una carpeta, un enlace o un submódulo.`);
    if (f.delete && !current) throw new UserError(`${f.path} no existe, no se puede borrar.`);
    // Se conserva el modo del archivo para no perder el permiso de ejecución.
    const entry = { path: f.path, mode: current?.mode ?? "100644", type: "blob" };
    entries.push(f.delete ? { ...entry, sha: null } : { ...entry, content: f.content });
  }

  const tree = await github<{ sha: string }>(repo, "POST", "/git/trees", { base_tree: root, tree: entries });
  if (tree.sha === root) return { repo, branch, head_sha: head, committed: false, reason: "Sin cambios." };
  const commit = await github<{ sha: string; html_url: string }>(repo, "POST", "/git/commits", {
    message,
    tree: tree.sha,
    parents: [head],
  });
  // force: false hace que GitHub rechace el cambio si alguien subió cambios entre medio.
  await expecting(
    github(repo, "PATCH", `/git/refs/heads/${encodePath(branch)}`, { sha: commit.sha, force: false }),
    { 422: `GitHub rechazó el cambio: la rama avanzó o está protegida. ${stale}` },
  );
  audit("commit_files", { repo, branch, sha: commit.sha, files: [...paths] });
  return {
    repo,
    branch,
    committed: true,
    head_sha: commit.sha,
    url: commit.html_url,
    files: [...paths],
  };
}

/** Trae a la rama de trabajo lo último de test. */
export async function updateBranch(repo: string, branch: string) {
  const head = await workHead(repo, branch);
  const sha = await targetHead(repo);
  const merge = await expecting(
    github<{ sha: string; html_url: string } | undefined>(repo, "POST", "/merges", {
      base: branch,
      head: sha,
      commit_message: `Merge ${TARGET_BRANCH} en ${branch}`,
    }),
    { 409: `${branch} tiene conflictos con ${TARGET_BRANCH}. Hay que resolverlos con git en ${branch}.` },
  );
  if (!merge) return { repo, branch, updated: false, head_sha: head, reason: "Ya está al día." };
  audit("update_branch", { repo, branch, sha: merge.sha });
  return { repo, branch, updated: true, head_sha: merge.sha, url: merge.html_url };
}

interface PullRequest {
  number: number;
  html_url: string;
}

/** Abre el pull request hacia test, o devuelve el que ya está abierto. No hace merge. */
export async function openPullRequest(repo: string, branch: string, title: string, body: string) {
  const target = await targetHead(repo);
  const head = await workHead(repo, branch);
  const result = (pr: PullRequest, created: boolean) => ({
    repo,
    branch,
    base: TARGET_BRANCH,
    created,
    number: pr.number,
    url: pr.html_url,
  });

  const query = new URLSearchParams({ state: "open", base: TARGET_BRANCH, head: `${repo.split("/")[0]}:${branch}` });
  const [open] = await github<PullRequest[]>(repo, "GET", `/pulls?${query}`);
  if (open) return result(open, false);

  const diff = await github<{ ahead_by: number }>(repo, "GET", `/compare/${target}...${head}`);
  if (diff.ahead_by === 0) throw new UserError(`${branch} no tiene commits nuevos respecto a ${TARGET_BRANCH}.`);

  const pr = await github<PullRequest>(repo, "POST", "/pulls", { title, body, head: branch, base: TARGET_BRANCH });
  audit("open_pull_request", { repo, branch, number: pr.number });
  return result(pr, true);
}
